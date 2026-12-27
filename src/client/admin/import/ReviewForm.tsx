import { F, Sel, Btn } from "@/client/admin";
import { ReviewCards } from "@/client/admin/import/ReviewCards";
import type { Player, SeasonLeague } from "@/client/admin";
import { teamRatingsFromBox } from "@/domain/stats";
import { fmtMinutes } from "@/domain/shared/format";
import type { ImportDraft } from "@/domain/import/resolve";
import type { GateResult } from "@/domain/import/verify";
import { LineAssignments } from "@/client/admin/import/LineAssignments";
import type { LineEntry } from "@/client/admin/import/line-assign";

type Props = {
  draft: ImportDraft;
  phase: string;
  gameState: { state: string; reason: string } | null;
  gate: GateResult | null;
  unresolved: string[];
  estimatedMinutes: number | null;
  entries: LineEntry[];
  playedIds: Set<string>;
  onAssign: (entry: LineEntry, to: string | null) => void;
  onPlayerCreated: (player: Player) => void;
  youtubeUrl: string;
  setYoutubeUrl: (v: string) => void;
  players: Player[];
  seasonLeagues: SeasonLeague[];
  updDraft: (k: string, v: unknown) => void;
  updBox: (playerId: string, k: string, v: string) => void;
  onSave: () => void;
  onBack: () => void;
};

export function ReviewForm({
  draft, phase, gameState, gate, unresolved, estimatedMinutes, entries, playedIds, onAssign, onPlayerCreated,
  youtubeUrl, setYoutubeUrl, players, seasonLeagues,
  updDraft, updBox, onSave, onBack,
}: Props) {
  const leagueMissing = !draft.seasonLeagueId;
  const unassigned = entries.some(e => e.assignee === null);
  // The state check has its own banner above.
  const gateFailures = (gate?.failures ?? []).filter(f => f.check !== "state");
  // A dropped column reaches the form as a plausible-looking zero, so it is the
  // one failure review cannot catch. The rest show up as numbers that misadd.
  const drift    = gateFailures.filter(f => f.check === "columns");
  const advisory = gateFailures.filter(f => f.check !== "columns");

  // Derived from the box currently in the form, so edits move the ratings.
  const rtg = teamRatingsFromBox(
    draft.boxScore,
    Number(draft.teamScore) || 0,
    Number(draft.opponentScore) || 0,
  );
  // Every season the league has run is listed, so the league name alone repeats
  // once per season and the archived ones are indistinguishable from the live
  // one. Picking the wrong twin files the game into a closed season.
  const leagueOptions = [
    ...(leagueMissing ? [{ value: "", label: "Select a league" }] : []),
    ...seasonLeagues.map(sl => ({ value: sl.id, label: `${sl.leagueName} · ${sl.seasonName}` })),
  ];

  return (
    <div className="flex flex-col gap-4">
      {gameState && gameState.state !== "final" && (
        <div className={[
          "py-[10px] px-[14px] rounded-lg text-xs border",
          gameState.state === "scheduled"
            ? "bg-[#8b1a1a18] border-[#8b1a1a40] text-ak-red-text"
            : "bg-[#8b5a0018] border-[#8b5a0040] text-[#b8860b]",
        ].join(" ")}>
          <div className="font-black mb-0.5">
            {gameState.state === "scheduled" ? "Game not yet played" : "Game may still be in progress"}
          </div>
          <div>{gameState.reason}</div>
        </div>
      )}

      {estimatedMinutes !== null && (
        <div className="py-[10px] px-[14px] rounded-lg bg-[#8b5a0018] border border-[#8b5a0040] text-xs text-[#b8860b]">
          <div className="font-black mb-0.5">Minutes are an estimate</div>
          <div>The sheet has none, so everyone with a recorded stat got an even share: {fmtMinutes(estimatedMinutes)} each.</div>
        </div>
      )}

      <LineAssignments
        entries={entries}
        players={players}
        box={draft.boxScore}
        disabled={phase === "saving"}
        onAssign={onAssign}
        onCreated={onPlayerCreated}
      />

      {(leagueMissing || drift.length > 0) && (
        <div className="py-[10px] px-[14px] rounded-lg bg-[#8b1a1a30] border border-[#8b1a1a] text-xs text-ak-red-text">
          <div className="font-black mb-1">Blocked - fix before saving:</div>
          {leagueMissing && (unresolved.length > 0
            ? unresolved.map((u, i) => <div key={i}>• {u}</div>)
            : <div>• No league matched the source URL. Pick one under Game info.</div>)}
          {drift.map((f, i) => <div key={i}>• {f.detail} Stats for it would save as zero.</div>)}
        </div>
      )}

      {advisory.length > 0 && (
        <div className="py-[10px] px-[14px] rounded-lg bg-[#8b1a1a18] border border-[#8b1a1a40] text-xs text-ak-red-text">
          <div className="font-black mb-1">⚠ Source data failed verification - check these before saving:</div>
          {advisory.map((f, i) => <div key={i}>• {f.detail}</div>)}
        </div>
      )}

      <div>
        <div className="text-[10px] font-black tracking-[0.15em] text-ak-text-dim mb-[10px] uppercase">Game info</div>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-[10px]">
          <F label="DATE"       value={draft.date}          onChange={v => updDraft("date", v)}          placeholder="YYYY-MM-DD" />
          <F label="OPPONENT"   value={draft.opponent}      onChange={v => updDraft("opponent", v)} />
          <Sel label="LEAGUE"   value={draft.seasonLeagueId || ""} onChange={v => updDraft("seasonLeagueId", v)} options={leagueOptions} />
          <Sel label="HOME/AWAY" value={draft.home ? "home" : "away"} onChange={v => updDraft("home", v === "home")} options={[{ value: "home", label: "Home" }, { value: "away", label: "Away" }]} />
          <Sel label="RESULT"   value={draft.result}        onChange={v => updDraft("result", v)}        options={[{ value: "W", label: "Win" }, { value: "L", label: "Loss" }, { value: "T", label: "Tie" }]} />
          <F label="OUR SCORE"  value={draft.teamScore}     onChange={v => updDraft("teamScore", v)}     type="number" />
          <F label="OPP SCORE"  value={draft.opponentScore} onChange={v => updDraft("opponentScore", v)} type="number" />
        </div>
      </div>

      <F label="YOUTUBE VIDEO URL (OPTIONAL)" type="url" value={youtubeUrl} onChange={setYoutubeUrl} placeholder="https://www.youtube.com/watch?v=..." />

      <div>
        <div className="text-[10px] font-black tracking-[0.15em] text-ak-text-dim mb-[8px] uppercase">
          Team ratings (derived from this box score)
        </div>
        <div className="flex gap-[10px]">
          <div className="flex-1 py-[10px] px-[12px] rounded-lg border border-ak-border bg-ak-surface2 text-center">
            <div className="text-[9px] font-black tracking-[0.12em] text-ak-text-dim mb-[4px]">OFF RTG</div>
            <div className="text-[18px] font-black text-ak-text">{rtg ? rtg.offRating.toFixed(1) : "-"}</div>
          </div>
          <div className="flex-1 py-[10px] px-[12px] rounded-lg border border-ak-border bg-ak-surface2 text-center">
            <div className="text-[9px] font-black tracking-[0.12em] text-ak-text-dim mb-[4px]">DEF RTG</div>
            <div className="text-[18px] font-black text-ak-text">{rtg ? rtg.defRating.toFixed(1) : "-"}</div>
          </div>
        </div>
        <div className="text-[10px] text-ak-text-dim mt-[6px]">
          Points per 100 possessions, poss = 0.96 * (FGA - OREB + TOV + 0.44 * FTA).
          {!rtg && " Shown once the per-player points match our score."}
        </div>
      </div>

      <div>
        <div className="text-[10px] font-black tracking-[0.15em] text-ak-text-dim mb-[10px] uppercase">Box score</div>
        <ReviewCards players={players} rows={draft.boxScore} playedIds={playedIds} onUpdate={updBox} />
      </div>

      <div className="flex gap-[10px] pt-1">
        <Btn
          onClick={onSave}
          variant="green"
          disabled={phase === "saving" || gameState?.state === "scheduled" || unassigned || leagueMissing || drift.length > 0}
        >
          {phase === "saving" ? "SAVING..." : "SAVE GAME"}
        </Btn>
        <Btn variant="ghost" onClick={onBack} disabled={phase === "saving"}>BACK</Btn>
      </div>
    </div>
  );
}
