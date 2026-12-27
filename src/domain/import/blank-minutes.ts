import { parseMinutes } from "@/domain/calendar/greek-date";

type ScrapedPlayer = Record<string, unknown>;
type Score = { home: number; away: number };

// Five on court for 40 minutes, plus five for each extra 5.
const REGULATION = 200;
const OVERTIME   = 25;

const COUNTED = ["PTS", "REB", "AST", "STL", "BLK", "TO", "PF"];
const SHOTS   = ["FT", "2PTS", "3PTS"];

function recordedAnything(p: ScrapedPlayer): boolean {
  return COUNTED.some(k => Number(Reflect.get(p, k)) > 0)
    || SHOTS.some(k => Number((Reflect.get(p, k) as { attempted?: number } | null | undefined)?.attempted) > 0);
}

// The sheet has no overtime row and never says how many were played, so one is
// assumed: tied after four quarters, with points scored since.
function wentToOvertime(finalScore: Score, quarterScores: Score[]): boolean {
  const home = quarterScores.reduce((a, q) => a + Number(q.home), 0);
  const away = quarterScores.reduce((a, q) => a + Number(q.away), 0);
  return quarterScores.length > 0 && home === away && home < finalScore.home;
}

// The source has published finished games with every MIN at 00:00, which reads as
// nobody having played. Nothing else on the sheet depends on minutes, its EF
// included, so an even share is the only estimate it supports.
export function fillBlankMinutes(
  players: ScrapedPlayer[],
  game: { finalScore: Score; quarterScores?: Score[] },
): { players: ScrapedPlayer[]; estimatedMinutes?: number } {
  const active = players.filter(recordedAnything).length;
  if (active < 5 || players.some(p => parseMinutes(p.MIN) > 0)) return { players };

  const total = REGULATION + (wentToOvertime(game.finalScore, game.quarterScores ?? []) ? OVERTIME : 0);
  const estimatedMinutes = +(total / active).toFixed(2);
  return {
    players: players.map(p => (recordedAnything(p) ? { ...p, MIN: String(estimatedMinutes) } : p)),
    estimatedMinutes,
  };
}

export function estimateDiff(estimatedMinutes: number | null | undefined) {
  return estimatedMinutes == null ? [] : [{ path: "minutes", from: 0, to: estimatedMinutes }];
}
