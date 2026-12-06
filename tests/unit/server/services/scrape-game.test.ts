// @ts-nocheck
import { vi, describe, it, expect, afterEach } from "vitest";

vi.mock("@/server/security/node/ssrf", () => ({
  assertSsrfSafe:       vi.fn().mockResolvedValue({ address: "203.0.113.7", family: 4 }),
  makeLockedDispatcher: vi.fn(() => ({ destroy: () => Promise.resolve() })),
}));

import { fetchGuarded } from "@/server/services/scrape-game";

const LISTING = "https://basketcity.sportstats.gr/men/teamdetails/id/TEAM";
const failWith = (err) => vi.stubGlobal("fetch", vi.fn().mockRejectedValue(err));
const answerWith = (body) => vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body)));
const sentUserAgent = () => globalThis.fetch.mock.calls[0][1].headers["User-Agent"];

afterEach(() => vi.unstubAllGlobals());

describe("fetchGuarded", () => {
  it("sends a browser's User-Agent to sportstats, which answers any other with a 404", async () => {
    answerWith("<html></html>");
    await fetchGuarded(LISTING);
    expect(sentUserAgent()).toMatch(/^Mozilla\/5\.0 \(.+\) Gecko\/\d+ Firefox\/\d+\.\d+$/);
  });

  it("keeps the site's own User-Agent for every other host", async () => {
    answerWith("<feed></feed>");
    await fetchGuarded("https://www.youtube.com/feeds/videos.xml?channel_id=CHANNEL");
    expect(sentUserAgent()).toBe("ArmaniKatehanoStats/1.0 (+https://armani-katehano.com)");
  });

  it("names the network cause, so an alert says why the site could not be reached", async () => {
    failWith(new TypeError("fetch failed", {
      cause: Object.assign(new Error("connect ECONNREFUSED 203.0.113.7:443"), { code: "ECONNREFUSED" }),
    }));
    await expect(fetchGuarded(LISTING)).rejects.toThrow(/^Upstream unreachable: fetch failed \(ECONNREFUSED\)$/);
  });

  it("keeps the message unchanged when the error carries no cause code", async () => {
    failWith(new TypeError("fetch failed"));
    await expect(fetchGuarded(LISTING)).rejects.toThrow(/^Upstream unreachable: fetch failed$/);
  });
});
