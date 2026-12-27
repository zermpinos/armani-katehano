import { parseGreekDate, parseMinutes, detectLeagueSlug } from "@/domain/calendar/greek-date";
import { fillBlankMinutes } from "./blank-minutes";
import { isUsTeam } from "./identity";
import { displayOpponent, type OpponentAliases } from "./opponents";
import { organizationForUrl } from "@/domain/leagues/organizations";
import { surnameKey } from "@/domain/players/format";

export interface RosterPlayer {
  id: string;
  number: number | string;
  // Absent skips the surname cross-check.
  name?: string;
  // seasonLeagueId -> jersey worn in that competition, when it differs
  numbersByLeague?: Map<string, number>;
}

export interface SeasonLeagueRef {
  id: string;
  leagueSlug: string;
  organization: string;
  sourceSlug: string | null;
  seasonStart: string | null;
  seasonEnd: string | null;
}

export interface ResolvedRow {
  playerId: string;
  min: number;
  pts: number; reb: number; orb: number; drb: number;
  ast: number; stl: number; blk: number; tov: number; pf: number;
  fgm: number; fga: number; fg2m: number; fg2a: number; fg3m: number; fg3a: number;
  ftm: number; fta: number;
  eff: number;
}

export type Line = Omit<ResolvedRow, "playerId">;

export interface ImportDraft {
  date: string;
  opponent: string;
  home: boolean;
  result: "W" | "L" | "T";
  teamScore: number;
  opponentScore: number;
  seasonLeagueId: string;
  sourceUrl: string | null;
  boxScore: ResolvedRow[];
}

export interface UnresolvedPlayer {
  number: number;
  name: string;
  line: Line;
}

export interface NameMismatch {
  number: number;
  scrapedName: string;
  playerId: string;
}

export interface ResolveResult {
  draft: ImportDraft;
  highlights: Record<string, boolean>;
  // League problems: an unattended caller stops on them, the form shows them until a league is picked.
  unresolved: string[];
  unresolvedPlayers: UnresolvedPlayer[];
  // A jersey matched a roster player whose surname is not the one on the sheet,
  // as when a teammate borrows a shirt for a game.
  nameMismatches: NameMismatch[];
  // The source's spelling, when it maps to no known team. The draft carries it
  // verbatim so a person can correct it in the form; an unattended caller has
  // nothing to correct it with and should stop.
  unknownOpponent?: string;
  // Set when the sheet had no minutes and each player got an even share instead.
  estimatedMinutes?: number;
}

type ScrapedPlayer = Record<string, unknown>;

export const ZERO_ROW: Line = {
  min: 0, pts: 0, reb: 0, orb: 0, drb: 0,
  ast: 0, stl: 0, blk: 0, tov: 0, pf: 0,
  fgm: 0, fga: 0, fg2m: 0, fg2a: 0, fg3m: 0, fg3a: 0,
  ftm: 0, fta: 0, eff: 0,
};

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function shot(cell: unknown): { made: number; attempted: number } {
  const c = cell as { made?: number; attempted?: number } | undefined;
  return { made: num(c?.made), attempted: num(c?.attempted) };
}

function lineOf(scraped: ScrapedPlayer): Line {
  const min = parseMinutes(scraped.MIN as string);
  if (min === 0) return { ...ZERO_ROW };

  const fg2 = shot(scraped["2PTS"]);
  const fg3 = shot(scraped["3PTS"]);
  const ft  = shot(scraped.FT);

  return {
    min,
    pts:  num(scraped.PTS),
    reb:  num(scraped.REB),
    orb:  num(scraped.OREB),
    drb:  num(scraped.DREB),
    ast:  num(scraped.AST),
    stl:  num(scraped.STL),
    blk:  num(scraped.BLK),
    tov:  num(scraped.TO),
    pf:   num(scraped.PF),
    fg2m: fg2.made, fg2a: fg2.attempted,
    fg3m: fg3.made, fg3a: fg3.attempted,
    fgm:  fg2.made + fg3.made,
    fga:  fg2.attempted + fg3.attempted,
    ftm:  ft.made, fta: ft.attempted,
    eff:  num(scraped.EF),
  };
}

// Both bounds, since the same league runs every year and the league alone
// cannot say which one. A missing bound is open in that direction.
function coversDate(sl: SeasonLeagueRef, playedOn: Date | null): boolean {
  if (!playedOn) return true;
  if (sl.seasonStart && new Date(sl.seasonStart) > playedOn) return false;
  return !sl.seasonEnd || new Date(sl.seasonEnd) >= playedOn;
}

function bySeasonStartDesc(a: SeasonLeagueRef, b: SeasonLeagueRef): number {
  return (b.seasonStart ?? "").localeCompare(a.seasonStart ?? "");
}

// /men/ URLs are shared by Rookie, BC6 and BC8, so the slug alone cannot pick a
// league. Anything the URL cannot settle becomes an unresolved entry for the
// admin rather than a silent default.
function resolveLeague(
  sourceUrl: string | null,
  playedOn: Date | null,
  seasonLeagues: SeasonLeagueRef[],
  unresolved: string[],
  known?: string | null,
): string {
  // The team listing labels each row with its league, which is the only place
  // a /men/ game says which one it belongs to.
  const slug = known ?? detectLeagueSlug(sourceUrl);
  if (!slug) {
    unresolved.push("No league could be detected from the source URL. Pick one under Game info.");
    return "";
  }

  // Two organizations can run inside one season and can name a competition the
  // same thing, so a source slug only identifies a league within the
  // organization the URL came from. An unrecognised host keeps the behaviour it
  // had before organizations existed rather than blocking an old source URL.
  const organization = organizationForUrl(sourceUrl);
  const eligible = seasonLeagues.filter(sl =>
    coversDate(sl, playedOn) && (!organization || sl.organization === organization),
  );

  if (slug === "men") {
    const candidates = eligible.filter(sl => sl.sourceSlug !== "wintercup");
    if (candidates.length === 1) return candidates[0].id;
    unresolved.push(
      candidates.length === 0
        ? "No active league covers this game date. Pick one under Game info, or configure the season."
        : `Several active leagues match this URL (${candidates.map(c => c.leagueSlug).join(", ")}). Pick one under Game info.`,
    );
    return "";
  }

  const matches = eligible.filter(sl => sl.sourceSlug === slug).sort(bySeasonStartDesc);
  if (matches.length) return matches[0].id;

  unresolved.push(`No active season found for league "${slug}". Pick one under Game info.`);
  return "";
}

export function resolve(
  raw: Record<string, unknown>,
  roster: RosterPlayer[],
  seasonLeagues: SeasonLeagueRef[],
  // Aliases are loaded by the caller: this module does no I/O. resolverInputs
  // refuses to run on an empty table, so production never passes nothing here.
  opts: { leagueSlug?: string | null; aliases?: OpponentAliases } = {},
): ResolveResult {
  const { game, teams, url: sourceUrl } = raw as {
    game: { homeTeam: string; awayTeam: string; date: string; finalScore: { home: number; away: number }; quarterScores?: { home: number; away: number }[] };
    teams: { name: string; players: ScrapedPlayer[] }[];
    url: string;
  };

  const akTeam = teams.find(t => isUsTeam(t.name));
  if (!akTeam) {
    const found = teams.map(t => `"${t.name}"`).join(", ");
    throw new Error(`Our team was not found in the scraped data. Teams in payload: ${found}`);
  }

  const { players: ourPlayers, estimatedMinutes } = fillBlankMinutes(akTeam.players, game);

  const isHome      = isUsTeam(game.homeTeam);
  const akScore     = isHome ? game.finalScore.home : game.finalScore.away;
  const oppScore    = isHome ? game.finalScore.away : game.finalScore.home;
  const oppTeamName = isHome ? game.awayTeam        : game.homeTeam;
  const result      = akScore > oppScore ? "W" : akScore < oppScore ? "L" : "T";
  const playedOn    = parseGreekDate(game.date);
  const mappedOpp   = displayOpponent(oppTeamName, opts.aliases ?? new Map());

  const unresolved: string[] = [];
  const seasonLeagueId = resolveLeague(sourceUrl ?? null, playedOn, seasonLeagues, unresolved, opts.leagueSlug);

  // A jersey is per-competition, and which competition is only known once
  // resolveLeague has run. An unresolved league keeps Player.number.
  const scoped: RosterPlayer[] = roster.map(r => {
    const override = seasonLeagueId ? r.numbersByLeague?.get(seasonLeagueId) : undefined;
    return override === undefined ? r : { ...r, number: override };
  });

  const played = ourPlayers.filter(p => parseMinutes(p.MIN as string) > 0);

  // A scraped jersey with no roster match would be dropped from the box score
  // entirely, so it blocks the save instead.
  const unresolvedPlayers: UnresolvedPlayer[] = [];
  for (const p of played) {
    if (!scoped.some(r => Number(r.number) === p["#"]))
      unresolvedPlayers.push({ number: Number(p["#"]), name: String(p.Players ?? "").trim(), line: lineOf(p) });
  }

  const nameMismatches: NameMismatch[] = [];
  for (const p of played) {
    const scrapedName = String(p.Players ?? "").trim();
    const key = surnameKey(scrapedName.split(/\s+/)[0] ?? "");
    if (!key) continue;
    for (const r of scoped) {
      if (Number(r.number) !== p["#"] || !r.name) continue;
      if (!r.name.split(/\s+/).some(t => surnameKey(t) === key))
        nameMismatches.push({ number: Number(p["#"]), scrapedName, playerId: r.id });
    }
  }

  const boxScore: ResolvedRow[] = [...scoped]
    .sort((a, b) => Number(a.number) - Number(b.number))
    .map(rosterPlayer => {
      const scraped = ourPlayers.find(p => p["#"] === Number(rosterPlayer.number));
      return { playerId: rosterPlayer.id, ...(scraped ? lineOf(scraped) : ZERO_ROW) };
    });

  const highlights: Record<string, boolean> = {};
  for (const p of played) {
    const rosterPlayer = scoped.find(r => Number(r.number) === p["#"]);
    if (rosterPlayer) highlights[rosterPlayer.id] = true;
  }

  return {
    draft: {
      date:           playedOn ? playedOn.toISOString().slice(0, 10) : "",
      opponent:       mappedOpp ?? oppTeamName,
      home:           isHome,
      result,
      teamScore:      akScore,
      opponentScore:  oppScore,
      seasonLeagueId,
      sourceUrl:      sourceUrl ?? null,
      boxScore,
    },
    highlights,
    unresolved,
    unresolvedPlayers,
    nameMismatches,
    ...(mappedOpp ? {} : { unknownOpponent: oppTeamName }),
    ...(estimatedMinutes === undefined ? {} : { estimatedMinutes }),
  };
}

export interface CommitRow {
  playerId: string;
  played:   boolean;
  minutes:  number;
  pts: number; reb: number; orb: number; drb: number;
  ast: number; stl: number; blk: number; tov: number; pf: number;
  fgm: number; fga: number; fg2m: number; fg2a: number; fg3m: number; fg3a: number;
  ftm: number; fta: number;
}

export interface CommitDraft {
  seasonLeagueId: string;
  opponent:       string;
  location:       "home" | "away";
  teamScore:      number;
  opponentScore:  number;
  result:         "W" | "L" | "T";
  playedOn:       string;
  sourceUrl:      string | null;
  boxScore:       CommitRow[];
}

// fgm/fga are summed here rather than carried from the resolver, because the
// review form edits the 2PT and 3PT splits independently. eff has no column on
// PlayerGameStat, so it is dropped.
export function toCommitInput(draft: ImportDraft): CommitDraft {
  return {
    seasonLeagueId: draft.seasonLeagueId,
    opponent:       draft.opponent,
    location:       draft.home ? "home" : "away",
    teamScore:      Number(draft.teamScore) || 0,
    opponentScore:  Number(draft.opponentScore) || 0,
    result:         draft.result,
    playedOn:       draft.date,
    sourceUrl:      draft.sourceUrl ?? null,
    boxScore: draft.boxScore.map(r => {
      const fg2m = r.fg2m || 0, fg2a = r.fg2a || 0;
      const fg3m = r.fg3m || 0, fg3a = r.fg3a || 0;
      return {
        playerId: r.playerId,
        played:   (r.min || 0) > 0,
        minutes:  r.min || 0,
        pts: r.pts || 0, reb: r.reb || 0, orb: r.orb || 0, drb: r.drb || 0,
        ast: r.ast || 0, stl: r.stl || 0, blk: r.blk || 0, tov: r.tov || 0,
        pf: r.pf || 0, fg2m, fg2a, fg3m, fg3a, fgm: fg2m + fg3m, fga: fg2a + fg3a,
        ftm: r.ftm || 0, fta: r.fta || 0,
      };
    }),
  };
}

export type FieldDiff = { path: string; from: unknown; to: unknown };

// Field-level diff between the resolver's draft and the admin-edited draft, so
// the audit log records exactly what a human changed before saving.
export function diffDraft(resolved: ImportDraft, final: ImportDraft): FieldDiff[] {
  const diffs: FieldDiff[] = [];
  const topKeys = [
    "date", "opponent", "home", "result",
    "teamScore", "opponentScore", "seasonLeagueId", "sourceUrl",
  ] as const;
  for (const k of topKeys) {
    const from = Reflect.get(resolved, k), to = Reflect.get(final, k);
    if (from !== to) diffs.push({ path: k, from, to });
  }
  const before = new Map(resolved.boxScore.map(r => [r.playerId, r as unknown as Record<string, unknown>]));
  for (const row of final.boxScore as unknown as Record<string, unknown>[]) {
    const prev = before.get(row.playerId as string);
    if (!prev) { diffs.push({ path: `box.${row.playerId}`, from: null, to: "added" }); continue; }
    for (const key of Object.keys(row)) {
      if (key === "playerId") continue;
      const from = Reflect.get(prev, key), to = Reflect.get(row, key);
      if (from !== to) diffs.push({ path: `box.${row.playerId}.${key}`, from, to });
    }
  }
  return diffs;
}
