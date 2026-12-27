import "@/server/_internal/node-only";
import { createHash } from "node:crypto";
import type { Agent } from "undici";
import { scrapeGame } from "@/server/integrations/scraper/boxscore";
import { ScrapedGameSchema } from "@/schemas/box-score";
import { assertSsrfSafe, makeLockedDispatcher } from "@/server/security/node/ssrf";
import { classifyScrapedGame, type ClassifyResult } from "@/domain/import/classify";

// Node.js's native fetch (undici-backed) accepts a non-standard `dispatcher` option
// that pins the connection to an already-resolved IP, closing the TOCTOU gap.
// Derived from fetch's own signature to avoid referencing RequestInit as a bare global.
type NodeRequestInit = NonNullable<Parameters<typeof fetch>[1]> & { dispatcher: Agent };

// Bounds the poll, which scrapes several URLs inside one function budget. An
// interactive scrape has a human to close the tab; a cron job does not.
const FETCH_TIMEOUT_MS = 8_000;

// The largest real page is about 650 KB. Counting the bytes after decompression,
// rather than trusting Content-Length, also stops a body that inflates past the cap.
const MAX_PAGE_BYTES = 5 * 1024 * 1024;

async function readCapped(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    bytes += value.byteLength;
    if (bytes > MAX_PAGE_BYTES) {
      await reader.cancel().catch(() => {});
      throw new ScrapeError("Upstream page too large", 502);
    }
    text += decoder.decode(value, { stream: true });
  }
}

export class ScrapeError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "ScrapeError";
  }
}

export interface ScrapeResult {
  data: any;
  gameState: ClassifyResult;
  bytesHash: string;
}

const OWN_USER_AGENT = "ArmaniKatehanoStats/1.0 (+https://armani-katehano.com)";

// sportstats answers any User-Agent but a recent browser's with a 404. The version
// rises more slowly than Firefox's own, so it never names one not released yet. If
// every listing 404s again, move both values to a version that passes.
const KNOWN_TO_PASS   = { version: 163, on: Date.UTC(2026, 11, 27) };
const VERSION_STEP_MS = 30 * 24 * 60 * 60 * 1000;

function browserUserAgent(now: number): string {
  const steps   = Math.max(0, Math.floor((now - KNOWN_TO_PASS.on) / VERSION_STEP_MS));
  const version = KNOWN_TO_PASS.version + steps;
  return `Mozilla/5.0 (X11; Linux x86_64; rv:${version}.0) Gecko/20100101 Firefox/${version}.0`;
}

export function userAgentFor(url: string, now = Date.now()): string {
  const host = new URL(url).hostname;
  return host === "sportstats.gr" || host.endsWith(".sportstats.gr") ? browserUserAgent(now) : OWN_USER_AGENT;
}

// The only outbound fetch in the import path. Game pages and team listings both
// come through here so the SSRF guard is written once.
export async function fetchGuarded(url: string): Promise<string> {
  const { address } = await assertSsrfSafe(url).catch(() => {
    throw new ScrapeError("URL not allowed", 400);
  });

  // Connect directly to the pre-validated IP - no second DNS resolution at fetch time.
  const dispatcher = makeLockedDispatcher(address);
  try {
    const response = await fetch(url, {
      redirect: "manual",
      headers: {
        "User-Agent": userAgentFor(url),
        "Accept":     "text/html,application/xhtml+xml",
      },
      dispatcher,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    } as NodeRequestInit);

    if (response.status >= 300 && response.status < 400)
      throw new ScrapeError("Upstream redirected - refusing to follow.", 502);

    if (!response.ok)
      throw new ScrapeError(`Upstream returned ${response.status}`, 502);

    return await readCapped(response);
  } catch (err) {
    if (err instanceof ScrapeError) throw err;
    // fetch reports every network failure as "fetch failed"; the code on its cause is the only part that says why.
    const code = (err as { cause?: { code?: string } }).cause?.code;
    throw new ScrapeError(`Upstream unreachable: ${(err as Error).message}${code ? ` (${code})` : ""}`, 502);
  } finally {
    await dispatcher.destroy().catch(() => {});
  }
}

export async function scrapeGameFromUrl(url: string): Promise<ScrapeResult> {
  const html = await fetchGuarded(url);

  let data: any;
  try {
    data = scrapeGame(html, url);
  } catch (err) {
    throw new ScrapeError((err as Error).message, 422);
  }

  const validation = ScrapedGameSchema.safeParse(data);
  if (!validation.success)
    throw new ScrapeError("Scraped data has unexpected shape - the source site may have changed format.", 422);

  if (!data.teams.length)
    throw new ScrapeError("No box score found - check the URL points to a game details page.", 422);

  const gameState = classifyScrapedGame(data);

  return { data, gameState, bytesHash: createHash("sha256").update(html).digest("hex") };
}
