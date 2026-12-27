// @ts-nocheck
import { vi, describe, it, expect, afterEach } from "vitest";

vi.mock("@/server/security/node/ssrf", () => ({
  assertSsrfSafe:       vi.fn().mockResolvedValue({ address: "203.0.113.7", family: 4 }),
  makeLockedDispatcher: vi.fn(() => ({ destroy: () => Promise.resolve() })),
}));

import { fetchGuarded, userAgentFor } from "@/server/services/scrape-game";

const LISTING = "https://basketcity.sportstats.gr/men/teamdetails/id/TEAM";
const failWith = (err) => vi.stubGlobal("fetch", vi.fn().mockRejectedValue(err));
const answerWith = (body) => vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body)));
const sentUserAgent = () => globalThis.fetch.mock.calls[0][1].headers["User-Agent"];

afterEach(() => vi.unstubAllGlobals());

// sportstats stopped accepting Firefox/145 on 2026-12-27, so a fixed version is an outage waiting for its date.
describe("userAgentFor", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const versionAfter = (days) => userAgentFor(LISTING, Date.UTC(2026, 11, 27) + days * DAY).match(/rv:(\d+)\.0\) Gecko\/20100101 Firefox\/(\d+)\.0$/).slice(1).map(Number);

  it("raises the browser version by one every 30 days", () => {
    expect(versionAfter(0)).toEqual([163, 163]);
    expect(versionAfter(29)).toEqual([163, 163]);
    expect(versionAfter(30)).toEqual([164, 164]);
    expect(versionAfter(365)).toEqual([175, 175]);
  });

  it("never goes below the version known to pass, even on a clock that runs behind", () => {
    expect(versionAfter(-90)).toEqual([163, 163]);
  });
});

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

  describe("page size", () => {
    const MB = 1024 * 1024;
    const streamOf = (chunks, onPull = () => {}) => {
      let i = 0;
      return new ReadableStream({
        pull(controller) {
          onPull();
          if (i < chunks.length) controller.enqueue(chunks[i++]);
          else controller.close();
        },
      });
    };

    it("refuses a page over 5 MB", async () => {
      answerWith("a".repeat(5 * MB + 1));
      await expect(fetchGuarded(LISTING)).rejects.toThrow(/^Upstream page too large$/);
    });

    it("stops reading once the page passes 5 MB", async () => {
      let pulls = 0;
      answerWith(streamOf(Array.from({ length: 12 }, () => new Uint8Array(MB)), () => pulls++));
      await expect(fetchGuarded(LISTING)).rejects.toThrow(/^Upstream page too large$/);
      expect(pulls).toBeLessThan(12);
    });

    it("returns a page of exactly 5 MB", async () => {
      answerWith("a".repeat(5 * MB));
      expect((await fetchGuarded(LISTING)).length).toBe(5 * MB);
    });

    it("decodes a character split across two chunks", async () => {
      const bytes = new TextEncoder().encode("<p>Βρωμικομέτα</p>");
      answerWith(streamOf([bytes.slice(0, 4), bytes.slice(4)]));
      expect(await fetchGuarded(LISTING)).toBe("<p>Βρωμικομέτα</p>");
    });
  });
});
