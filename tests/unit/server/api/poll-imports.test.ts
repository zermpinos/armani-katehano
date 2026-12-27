// @ts-nocheck
import { vi, describe, it, expect, beforeEach } from "vitest";

const { mockPrisma, mockDiscover, mockScrapeAndResolve, mockCommitImport, MockCommitError, mockFinishCronRun, mockNotify, mockSyncFixtures, mockLoadAliases, mockAliasPrompt, mockFetchGuarded } = vi.hoisted(() => {
  class MockCommitError extends Error {
    constructor(message, status) { super(message); this.status = status; }
  }
  return {
    mockPrisma:           { game: { findMany: vi.fn() } },
    mockDiscover:         vi.fn(),
    mockScrapeAndResolve: vi.fn(),
    mockCommitImport:     vi.fn(),
    MockCommitError,
    mockFinishCronRun:    vi.fn(),
    mockNotify:           vi.fn(),
    mockSyncFixtures:     vi.fn(),
    mockLoadAliases:      vi.fn(),
    mockAliasPrompt:      vi.fn(),
    mockFetchGuarded:     vi.fn(),
  };
});

vi.mock("@/server/db/client", () => ({ default: mockPrisma }));
vi.mock("@/server/security/edge", () => ({ securityHeaders: () => ({ "X-Test": "1" }) }));
vi.mock("@/server/security/node",  () => ({ auditLog: vi.fn() }));
vi.mock("@/server/services/cron-run", () => ({
  startCronRun:  vi.fn().mockResolvedValue("run1"),
  finishCronRun: mockFinishCronRun,
}));
vi.mock("@/server/services/discover-games", () => ({ discoverGames: mockDiscover }));
vi.mock("@/server/services/import-pipeline", () => ({
  scrapeAndResolve:    mockScrapeAndResolve,
  loadOpponentAliases: mockLoadAliases,
}));
vi.mock("@/server/services/sync-fixtures", () => ({ syncFixtures: mockSyncFixtures }));
vi.mock("@/server/integrations/slack/client", () => ({ sendAliasPrompt: mockAliasPrompt }));
vi.mock("@/server/services/cache-invalidation", () => ({ invalidateForScheduleMutation: vi.fn() }));
vi.mock("@/server/services/import-commit", () => ({
  commitImport: mockCommitImport,
  CommitError:  MockCommitError,
}));
vi.mock("@/server/integrations/email/client", () => ({ sendImportNotification: mockNotify }));
vi.mock("@/server/services/scrape-game", () => ({ fetchGuarded: mockFetchGuarded }));

import handler from "../../../../pages/api/cron/poll-imports";
import vercel from "../../../../vercel.json";

const NOW     = new Date("2026-03-28T21:00:00Z");
const GAME_ID = "172B9468-3076-4D51-ADF8-560555B99406";
const BASE    = "https://basketcity.sportstats.gr/winter-cup/gamedetails/id/";
const SOURCE_URL = BASE + GAME_ID;

// Played today, so well inside the window with days of runs still to come.
const TODAY      = "Σάββατο, 28 Μαρτίου 2026";
// Past LAST_RUN_MS: tonight is the final run that will see it.
const LAST_WEEK  = "Κυριακή, 22 Μαρτίου 2026";
// Outside the seven day window entirely.
const LONG_AGO   = "Παρασκευή, 20 Μαρτίου 2026";

const listed = (over = {}) => ({
  gameId: GAME_ID, url: SOURCE_URL, leagueSlug: "wintercup",
  round: "regular", dateText: TODAY, hasScore: true, ...over,
});

const DRAFT = {
  date: "2026-03-28", opponent: "Rivals BC", home: true, result: "W",
  teamScore: 11, opponentScore: 8, seasonLeagueId: "clseasonleague0000000001",
  sourceUrl: SOURCE_URL,
  boxScore: [{
    playerId: "clplayer00000000000000a1",
    min: 20, pts: 11, reb: 4, orb: 1, drb: 3, ast: 2, stl: 1, blk: 0, tov: 2, pf: 3,
    fgm: 4, fga: 7, fg2m: 3, fg2a: 5, fg3m: 1, fg3a: 2, ftm: 2, fta: 2, eff: 12,
  }],
};

const pipelineResult = (over = {}) => ({
  data: {}, gameState: { state: "final", reason: "all 4 quarters complete" },
  gate: { ok: true, failures: [] }, draft: DRAFT, highlights: {},
  unresolved: [], unresolvedPlayers: [], nameMismatches: [], ...over,
});

const mockReq = (o = {}) => ({
  method:  o.method  ?? "GET",
  headers: o.headers ?? { authorization: "Bearer test-secret" },
});
const mockRes = () => ({
  statusCode: 0, body: null,
  setHeader:  vi.fn(),
  revalidate: vi.fn().mockResolvedValue(undefined),
  status(c) { this.statusCode = c; return this; },
  json(b)   { this.body = b;       return this; },
});

const summary = () => mockFinishCronRun.mock.calls[0][1].summary;
const alert   = () => mockNotify.mock.calls[0][0];

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  process.env.CRON_SECRET = "test-secret";
  mockDiscover.mockResolvedValue({ games: [listed()], errors: [] });
  mockPrisma.game.findMany.mockResolvedValue([]);
  mockScrapeAndResolve.mockResolvedValue(pipelineResult());
  mockCommitImport.mockResolvedValue({ gameId: "clgame000000000000000001" });
  mockNotify.mockResolvedValue(undefined);
  mockLoadAliases.mockResolvedValue(new Map());
  mockSyncFixtures.mockResolvedValue({ created: [], changed: [], unmapped: [], skipped: [] });
  mockAliasPrompt.mockResolvedValue(true);
  mockFetchGuarded.mockResolvedValue("");
});

describe("poll-imports auth", () => {
  it("returns 405 on non-GET", async () => {
    const res = mockRes();
    await handler(mockReq({ method: "POST" }), res);
    expect(res.statusCode).toBe(405);
    expect(mockDiscover).not.toHaveBeenCalled();
  });

  it("returns 401 with a wrong bearer", async () => {
    const res = mockRes();
    await handler(mockReq({ headers: { authorization: "Bearer wrongxx" } }), res);
    expect(res.statusCode).toBe(401);
    expect(mockDiscover).not.toHaveBeenCalled();
  });

  it("returns 401 when CRON_SECRET is unset", async () => {
    delete process.env.CRON_SECRET;
    const res = mockRes();
    await handler(mockReq(), res);
    expect(res.statusCode).toBe(401);
  });
});

// A live game can look final on its page: four quarters filled, summing to the
// running score. 01:00 to 05:59 UTC is 03:00 to 08:59 in Athens, when none is.
describe("poll-imports schedule", () => {
  it("runs at an hour when no game can still be in play", () => {
    const cron = vercel.crons.find(c => c.path === "/api/cron/poll-imports");
    const hourUtc = Number(cron.schedule.split(" ")[1]);
    expect(hourUtc).toBeGreaterThanOrEqual(1);
    expect(hourUtc).toBeLessThanOrEqual(5);
  });
});

describe("poll-imports candidate selection", () => {
  // The same game has been served under /winter-cup/ and /super-winter-cup/,
  // and one stored URL ends in a newline, so the string is not an identity.
  it("treats a game id as imported however its stored URL is spelt", async () => {
    mockPrisma.game.findMany.mockResolvedValue([
      { sourceUrl: `https://basketcity.sportstats.gr/super-winter-cup/gamedetails/id/${GAME_ID}\n` },
    ]);
    const res = mockRes();
    await handler(mockReq(), res);
    expect(mockScrapeAndResolve).not.toHaveBeenCalled();
    expect(res.body).toEqual({ ok: true, committed: 0, skipped: 0 });
  });

  it("treats a stored lower-case game id as imported", async () => {
    mockPrisma.game.findMany.mockResolvedValue([{ sourceUrl: SOURCE_URL.toLowerCase() }]);
    await handler(mockReq(), mockRes());
    expect(mockScrapeAndResolve).not.toHaveBeenCalled();
  });

  it("ignores a game played longer ago than the window", async () => {
    mockDiscover.mockResolvedValue({ games: [listed({ dateText: LONG_AGO })], errors: [] });
    await handler(mockReq(), mockRes());
    expect(mockScrapeAndResolve).not.toHaveBeenCalled();
  });

  it("takes at most three, newest first", async () => {
    const day = n => ({ ...listed(), gameId: `id-${n}`, url: BASE + n, dateText: `2${n} Μαρτίου 2026` });
    mockDiscover.mockResolvedValue({ games: [day(3), day(7), day(5), day(6)], errors: [] });
    await handler(mockReq(), mockRes());
    expect(mockScrapeAndResolve).toHaveBeenCalledTimes(3);
    expect(mockScrapeAndResolve.mock.calls.map(c => c[0])).toEqual([BASE + 7, BASE + 6, BASE + 5]);
  });

  it("reports a listing that could not be read, and does not go quiet about it", async () => {
    mockDiscover.mockResolvedValue({ games: [], errors: ["BC6: Upstream unreachable"] });
    await handler(mockReq(), mockRes());
    expect(summary().skipped[0]).toEqual({
      sourceUrl: "listing", reason: "BC6: Upstream unreachable", transient: false,
    });
    expect(mockNotify).toHaveBeenCalledTimes(1);
  });
});

describe("poll-imports commit gate", () => {
  it("commits a final, all-green, fully resolved scrape", async () => {
    const res = mockRes();
    await handler(mockReq(), res);
    expect(mockCommitImport).toHaveBeenCalledTimes(1);
    const [input] = mockCommitImport.mock.calls[0];
    expect(input.opponent).toBe("Rivals BC");
    expect(input.boxScore[0].minutes).toBe(20);
    expect(res.body).toEqual({ ok: true, committed: 1, skipped: 0 });
  });

  // The /men/ path is shared by three leagues, so the listing label is the only
  // thing that can say which one a game belongs to.
  it("passes the league from the listing into the resolver", async () => {
    mockDiscover.mockResolvedValue({ games: [listed({ leagueSlug: "bc6" })], errors: [] });
    await handler(mockReq(), mockRes());
    expect(mockScrapeAndResolve).toHaveBeenCalledWith(SOURCE_URL, { leagueSlug: "bc6" });
  });

  it("carries the round from the listing into the commit", async () => {
    mockDiscover.mockResolvedValue({ games: [listed({ round: "semifinal" })], errors: [] });
    await handler(mockReq(), mockRes());
    expect(mockCommitImport.mock.calls[0][0].round).toBe("semifinal");
  });

  it("records on the audit line that the minutes were estimated", async () => {
    mockScrapeAndResolve.mockResolvedValue(pipelineResult({ estimatedMinutes: 33.33 }));
    await handler(mockReq(), mockRes());
    expect(mockCommitImport.mock.calls[0][0].importDiff).toEqual([{ path: "minutes", from: 0, to: 33.33 }]);
  });

  it("records no difference when the source published the minutes", async () => {
    await handler(mockReq(), mockRes());
    expect(mockCommitImport.mock.calls[0][0].importDiff ?? []).toEqual([]);
  });

  it("revalidates ISR paths through the cron response", async () => {
    const res = mockRes();
    await handler(mockReq(), res);
    await mockCommitImport.mock.calls[0][1].revalidate("/games");
    expect(res.revalidate).toHaveBeenCalledWith("/games");
  });

  it("skips a game that is not final", async () => {
    mockScrapeAndResolve.mockResolvedValue(pipelineResult({ gameState: { state: "live", reason: "Q4 open" } }));
    await handler(mockReq(), mockRes());
    expect(mockCommitImport).not.toHaveBeenCalled();
    expect(summary().skipped[0].reason).toBe("state live");
  });

  it("skips a scrape with any gate failure, including a non-blocking one", async () => {
    mockScrapeAndResolve.mockResolvedValue(pipelineResult({
      gate: { ok: false, failures: [{ check: "score", detail: "sums to 10, final says 11" }] },
    }));
    await handler(mockReq(), mockRes());
    expect(mockCommitImport).not.toHaveBeenCalled();
    expect(summary().skipped[0].reason).toBe("failed verification");
  });

  it("skips when the league did not resolve", async () => {
    mockScrapeAndResolve.mockResolvedValue(pipelineResult({ unresolved: ["Pick a league."] }));
    await handler(mockReq(), mockRes());
    expect(summary().skipped[0].reason).toBe("league unresolved");
  });

  it("skips an opponent with no known name rather than publishing the source spelling", async () => {
    mockScrapeAndResolve.mockResolvedValue(pipelineResult({ unknownOpponent: "BRAND NEW TEAM" }));
    await handler(mockReq(), mockRes());
    expect(mockCommitImport).not.toHaveBeenCalled();
    expect(summary().skipped[0].reason).toBe('unknown opponent "BRAND NEW TEAM"');
    expect(summary().unknownOpponents).toEqual([
      { scrapedName: "BRAND NEW TEAM", suggestion: "Brand New Team", sourceUrl: SOURCE_URL },
    ]);
  });

  it("skips when a jersey that played is not on the roster", async () => {
    mockScrapeAndResolve.mockResolvedValue(pipelineResult({ unresolvedPlayers: [{ number: 99, name: "New Guy" }] }));
    await handler(mockReq(), mockRes());
    expect(summary().skipped[0].reason).toBe("player not on roster");
  });

  it("skips when a jersey was worn by someone other than its owner", async () => {
    mockScrapeAndResolve.mockResolvedValue(pipelineResult({
      nameMismatches: [{ number: 6, scrapedName: "ΧΑΛΚΙΑΔΑΚΗΣ ΧΑΡΗΣ", playerId: "p6" }],
    }));
    await handler(mockReq(), mockRes());
    expect(mockCommitImport).not.toHaveBeenCalled();
    expect(summary().skipped[0]).toMatchObject({ reason: 'jersey #6 worn by "ΧΑΛΚΙΑΔΑΚΗΣ ΧΑΡΗΣ"', transient: false });
  });

  it("skips a draft the write schema rejects", async () => {
    mockScrapeAndResolve.mockResolvedValue(pipelineResult({ draft: { ...DRAFT, seasonLeagueId: "" } }));
    await handler(mockReq(), mockRes());
    expect(summary().skipped[0].reason).toBe("draft failed schema validation");
  });
});

describe("poll-imports alerting", () => {
  it("emails when a game is stuck on something a person must fix", async () => {
    mockScrapeAndResolve.mockResolvedValue(pipelineResult({ unresolvedPlayers: [{ number: 99, name: "New Guy" }] }));
    await handler(mockReq(), mockRes());
    expect(alert().kind).toBe("stalled");
    expect(alert().entries).toEqual([{ sourceUrl: SOURCE_URL, reason: "player not on roster" }]);
  });

  // Dropped with the old games, an unreadable date let a source format change go unnoticed.
  it("emails about a played game whose date it cannot read", async () => {
    const dateText = "Σάββατο, 28 Μάρζου 2026";
    mockDiscover.mockResolvedValue({ games: [listed({ dateText })], errors: [] });
    await handler(mockReq(), mockRes());
    expect(mockScrapeAndResolve).not.toHaveBeenCalled();
    expect(alert().kind).toBe("stalled");
    expect(alert().entries).toEqual([{ sourceUrl: SOURCE_URL, reason: `unreadable date "${dateText}"` }]);
  });

  it("stays quiet about an unreadable date on a game already imported", async () => {
    mockPrisma.game.findMany.mockResolvedValue([{ sourceUrl: SOURCE_URL }]);
    mockDiscover.mockResolvedValue({ games: [listed({ dateText: "no date here" })], errors: [] });
    await handler(mockReq(), mockRes());
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("stays quiet while a game is still settling", async () => {
    mockScrapeAndResolve.mockResolvedValue(pipelineResult({ gameState: { state: "live", reason: "Q4 open" } }));
    await handler(mockReq(), mockRes());
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("stays quiet when everything committed", async () => {
    await handler(mockReq(), mockRes());
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("stays quiet on a night with nothing new to import", async () => {
    mockDiscover.mockResolvedValue({ games: [], errors: [] });
    const res = mockRes();
    await handler(mockReq(), res);
    expect(mockNotify).not.toHaveBeenCalled();
    expect(res.body).toEqual({ ok: true, committed: 0, skipped: 0 });
  });

  // Otherwise a game that never settles drops out of the window unannounced.
  it("emails on the last run that will see a game, even for a settling reason", async () => {
    mockDiscover.mockResolvedValue({ games: [listed({ dateText: LAST_WEEK })], errors: [] });
    mockScrapeAndResolve.mockResolvedValue(pipelineResult({ gameState: { state: "live", reason: "Q4 open" } }));
    await handler(mockReq(), mockRes());
    expect(mockNotify).toHaveBeenCalledTimes(1);
    expect(alert().entries[0].reason).toBe("state live");
  });

  it("emails when the run itself throws", async () => {
    mockDiscover.mockRejectedValue(new Error("boom"));
    const res = mockRes();
    await handler(mockReq(), res);
    expect(res.statusCode).toBe(500);
    expect(alert()).toEqual({ kind: "stalled", entries: [], error: "boom" });
  });

  it("still finishes the run when the alert cannot be sent", async () => {
    mockNotify.mockRejectedValue(new Error("smtp down"));
    mockScrapeAndResolve.mockResolvedValue(pipelineResult({ unresolved: ["Pick a league."] }));
    const res = mockRes();
    await handler(mockReq(), res);
    expect(res.statusCode).toBe(200);
    expect(mockFinishCronRun).toHaveBeenCalledWith("run1", expect.objectContaining({ ok: true }));
  });
});

describe("poll-imports resilience", () => {
  it("keeps going after one candidate throws", async () => {
    const second = BASE + "SECOND";
    mockDiscover.mockResolvedValue({
      games: [listed(), listed({ gameId: "SECOND", url: second })], errors: [],
    });
    mockScrapeAndResolve
      .mockRejectedValueOnce(new Error("Upstream unreachable"))
      .mockResolvedValueOnce(pipelineResult({ draft: { ...DRAFT, sourceUrl: second } }));

    const res = mockRes();
    await handler(mockReq(), res);

    expect(mockCommitImport).toHaveBeenCalledTimes(1);
    expect(res.body).toEqual({ ok: true, committed: 1, skipped: 1 });
    expect(summary().skipped[0]).toEqual({ sourceUrl: SOURCE_URL, reason: "Upstream unreachable", transient: false });
  });

  it("records a commit rejection as a skip rather than failing the run", async () => {
    mockCommitImport.mockRejectedValue(new MockCommitError("This game has already been imported.", 409));
    const res = mockRes();
    await handler(mockReq(), res);
    expect(res.statusCode).toBe(200);
    expect(summary().skipped[0].reason).toBe("commit: This game has already been imported.");
  });

  it("returns 500 and marks the run failed when the imported-game lookup throws", async () => {
    mockPrisma.game.findMany.mockRejectedValue(new Error("db down"));
    const res = mockRes();
    await handler(mockReq(), res);
    expect(res.statusCode).toBe(500);
    expect(mockFinishCronRun).toHaveBeenCalledWith("run1", { ok: false, error: "db down" });
  });
});

// The listing fetch already carries the schedule, so the poll is what keeps
// UpcomingGame current. syncFixtures has its own tests; these cover the handoff.
describe("poll-imports fixture sync", () => {
  it("hands the unplayed rows to the sync", async () => {
    const fixture = listed({ gameId: "F1", hasScore: false });
    mockDiscover.mockResolvedValue({ games: [], fixtures: [fixture], errors: [] });
    await handler(mockReq(), mockRes());
    expect(mockSyncFixtures).toHaveBeenCalledWith([fixture], expect.anything());
  });

  it("records what the sync did on the run", async () => {
    mockSyncFixtures.mockResolvedValue({
      created:  [{ opponent: "Atalantoi Hawks", scheduledFor: new Date("2026-09-19T13:15:00Z") }],
      changed:  [],
      unmapped: [{ scrapedName: "BRAND NEW TEAM", suggestion: "Brand New Team", dateText: "1 Μαρτίου 2026" }],
      skipped:  [],
    });
    await handler(mockReq(), mockRes());
    expect(summary().fixtures.created).toEqual(["Atalantoi Hawks 2026-09-19T13:15:00.000Z"]);
    expect(summary().fixtures.unmapped[0].suggestion).toBe("Brand New Team");
  });

  // Writing the schedule is secondary to importing results, so it must not be
  // able to take the import down with it.
  it("imports results even when the fixture sync fails", async () => {
    mockSyncFixtures.mockRejectedValue(new Error("fixture table locked"));
    const res = mockRes();
    await handler(mockReq(), res);
    expect(res.statusCode).toBe(200);
    expect(mockCommitImport).toHaveBeenCalledTimes(1);
    expect(summary().fixtures.skipped[0]).toMatch(/fixture sync failed: fixture table locked/);
  });
});

// The alias prompt carries the buttons that write the name, so it goes to
// Slack directly rather than through the alert path that falls back to email.
describe("poll-imports alias prompt", () => {
  const unmapped = [{ scrapedName: "BRAND NEW TEAM", suggestion: "Brand New Team", dateText: "1 Μαρτίου 2026" }];

  it("asks Slack for a name the alias table does not cover", async () => {
    mockSyncFixtures.mockResolvedValue({ created: [], changed: [], unmapped, skipped: [] });
    await handler(mockReq(), mockRes());
    expect(mockAliasPrompt).toHaveBeenCalledWith(unmapped);
  });

  it("stays quiet when every opponent is already named", async () => {
    await handler(mockReq(), mockRes());
    expect(mockAliasPrompt).not.toHaveBeenCalled();
  });

  // Slack being down is not a reason to lose the night's imports.
  it("still finishes the run when the prompt cannot be delivered", async () => {
    mockSyncFixtures.mockResolvedValue({ created: [], changed: [], unmapped, skipped: [] });
    mockAliasPrompt.mockRejectedValue(new Error("slack unreachable"));
    const res = mockRes();
    await handler(mockReq(), res);
    expect(res.statusCode).toBe(200);
    expect(mockCommitImport).toHaveBeenCalledTimes(1);
  });
});

// The organisers post the replay by the time the stats are up, so the video can
// ride along with the commit instead of needing a pass of its own.
describe("poll-imports replay video", () => {
  const FEED = `<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns="http://www.w3.org/2005/Atom">
 <entry><yt:videoId>h2a3hdhyZ2Y</yt:videoId><title>Dragons-Sharks ( Σάββατο 28/3/26)</title></entry>
 <entry><yt:videoId>2ebwcUbtvrA</yt:videoId><title>Armani Katehano-Rivals BC ( Σάββατο 28/3/26)</title></entry>
</feed>`;

  it("commits the game with the replay uploaded for its date", async () => {
    mockFetchGuarded.mockResolvedValue(FEED);
    await handler(mockReq(), mockRes());
    expect(mockCommitImport.mock.calls[0][0].youtubeUrl).toBe("https://www.youtube.com/watch?v=2ebwcUbtvrA");
    expect(summary().committed[0].youtubeUrl).toBe("https://www.youtube.com/watch?v=2ebwcUbtvrA");
  });

  it("commits the game without a video when none matches", async () => {
    await handler(mockReq(), mockRes());
    expect(mockCommitImport).toHaveBeenCalledTimes(1);
    expect(mockCommitImport.mock.calls[0][0].youtubeUrl).toBeNull();
  });

  // A missing video costs a link a person can paste; a missing game costs the stats.
  it("still commits when the feed cannot be read, and records why", async () => {
    mockFetchGuarded.mockRejectedValue(new Error("Upstream returned 503"));
    const res = mockRes();
    await handler(mockReq(), res);
    expect(res.body).toEqual({ ok: true, committed: 1, skipped: 0 });
    expect(mockCommitImport.mock.calls[0][0].youtubeUrl).toBeNull();
    expect(summary().videoFeedError).toBe("Upstream returned 503");
  });

  it("still commits when the feed is outside the page limits, and records why", async () => {
    mockFetchGuarded.mockResolvedValue(`<feed>${"<a>".repeat(300)}${"</a>".repeat(300)}</feed>`);
    const res = mockRes();
    await handler(mockReq(), res);
    expect(res.body).toEqual({ ok: true, committed: 1, skipped: 0 });
    expect(mockCommitImport.mock.calls[0][0].youtubeUrl).toBeNull();
    expect(summary().videoFeedError).toMatch(/outside the expected limits/);
  });

  it("does not fetch the feed on a night with nothing to import", async () => {
    mockDiscover.mockResolvedValue({ games: [], errors: [] });
    await handler(mockReq(), mockRes());
    expect(mockFetchGuarded).not.toHaveBeenCalled();
  });
});
