import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Dices, X, Check, RotateCcw } from 'lucide-react';
import { useMatchScheduleStore, type ScheduledMatch } from '../stores/matchScheduleStore';
import { useCanvasStore } from '../stores/canvasStore';
import type { SavedTeam } from '../stores/teamDbStore';
import type { SavedMatchResult } from '../stores/matchResultsStore';
import type { TournamentSettings, SportType } from '../types/tournament';
import { ordinal } from '../lib/scheduleGen';
import { isPoolFinished } from '../lib/scheduleFlowGraph';
import { computeStandings, extractKnockoutStage, isPlaceholderTeamName, bareStageLabel, ScheduleBadge } from './TournamentManager';

const POOL_RANK_RE = /^(\d+)(?:st|nd|rd|th)\s+(.+)$/;

interface PotMember {
  /** `${poolName}|${rank}` — unique per real pool-rank, so re-opening the
   *  modal (or a later draw within the same session) never double-counts
   *  the same pot member twice even if more than one slot happens to
   *  reference it (shouldn't happen in a well-formed bracket, but this
   *  keeps a malformed one from silently drawing a team "twice"). */
  key: string;
  rank: number;
  poolName: string;
  team: { id: string; name: string; shortName?: string; color: string; logo?: string };
}
interface DrawSlot {
  key: string; // `${matchId}:${side}`
  matchId: string;
  side: 'A' | 'B';
  label: string;
  expectedRank: number;
}

export interface BracketDrawModalProps {
  tournament: { id: string; sport: SportType; settings?: TournamentSettings };
  /** Every knockout-stage match in this category/tier scope already —
   *  same `matches` BracketPanel already passes to BracketView. Slots are
   *  found by scanning these directly rather than pre-computing an "entry
   *  stage" per tier — any slot whose CURRENT reference is still a plain
   *  pool-rank placeholder ("1st Pool A") is draw-eligible regardless of
   *  which structural stage it happens to sit in. */
  matches: ScheduledMatch[];
  /** Every match in this category, pool-stage included — needed to check
   *  whether a referenced pool's round-robin is actually finished yet. */
  allCategoryMatches: ScheduledMatch[];
  teams: SavedTeam[];
  results: SavedMatchResult[];
  category?: string;
  onClose: () => void;
}

/** A pool/group's round-robin is decided, but the knockout slots that
 *  reference it were generated with "Manual pick" fill mode (or just
 *  haven't resolved yet) — this is the live "draw ceremony" moment: pots
 *  of REAL, already-decided teams (1st-place finishers, 2nd-place
 *  finishers, ...) get assigned to bracket slots, same idea as the Draw
 *  tab's own team-to-pool ceremony but one stage later. Reuses the exact
 *  same patch shape BracketView's own pickManualTeam already writes (team
 *  identity only — teamXPlaceholder is deliberately NEVER cleared, see its
 *  own doc comment, so "Reset to TBD" keeps working afterwards same as any
 *  other manual pick) — Apply here is just that function, called in bulk. */
export function BracketDrawModal({ tournament, matches, allCategoryMatches, teams, results, category, onClose }: BracketDrawModalProps) {
  const { updateMatch } = useMatchScheduleStore();
  const settings = tournament.settings;

  const { pots, slots } = useMemo(() => {
    const pots = new Map<number, PotMember[]>();
    const slots: DrawSlot[] = [];
    const finishedCache = new Map<string, boolean>();
    const standingsCache = new Map<string, ReturnType<typeof computeStandings>>();
    const finished = (poolName: string) => {
      if (!finishedCache.has(poolName)) finishedCache.set(poolName, isPoolFinished(poolName, allCategoryMatches, tournament.id, category));
      return finishedCache.get(poolName)!;
    };
    const standingsFor = (poolName: string) => {
      if (!standingsCache.has(poolName)) {
        standingsCache.set(poolName, computeStandings(teams.filter(t => t.group === poolName), results, settings!, tournament.sport));
      }
      return standingsCache.get(poolName)!;
    };

    for (const m of matches) {
      if (!extractKnockoutStage(m)) continue;
      for (const side of ['A', 'B'] as const) {
        const curName = side === 'A' ? m.teamAName : m.teamBName;
        const placeholderText = side === 'A' ? m.teamAPlaceholder : m.teamBPlaceholder;
        const refText = placeholderText || (curName && isPlaceholderTeamName(curName) ? curName : null);
        if (!refText) continue;
        const parsed = POOL_RANK_RE.exec(refText);
        if (!parsed) continue;
        const rank = parseInt(parsed[1], 10);
        const poolName = parsed[2];
        if (!finished(poolName)) continue; // not ready to draw yet — pool still in progress
        slots.push({
          key: `${m.id}:${side}`, matchId: m.id, side,
          label: `${bareStageLabel(m)}${m.tier ? ` ${m.tier}` : ''}`,
          expectedRank: rank,
        });
        const memberKey = `${poolName}|${rank}`;
        if (!pots.has(rank)) pots.set(rank, []);
        if (!pots.get(rank)!.some(p => p.key === memberKey)) {
          const row = standingsFor(poolName)[rank - 1];
          if (row) pots.get(rank)!.push({ key: memberKey, rank, poolName, team: { id: row.teamId, name: row.name, shortName: row.shortName, color: row.color, logo: row.logo } });
        }
      }
    }
    return { pots, slots };
  }, [matches, allCategoryMatches, teams, results, settings, tournament.id, tournament.sport, category]);

  const sortedRanks = useMemo(() => Array.from(pots.keys()).sort((a, b) => a - b), [pots]);

  // slotKey -> memberKey — local draft, nothing written to the schedule
  // until Apply, same draft-then-commit shape as everything else this
  // session (Flow View's own rewiring, etc).
  const [assignments, setAssignments] = useState<Map<string, string>>(new Map());
  const [armedMember, setArmedMember] = useState<string | null>(null);

  const assignedSlotKeys = useMemo(() => new Set(assignments.keys()), [assignments]);
  const assignedMemberKeys = useMemo(() => new Set(assignments.values()), [assignments]);
  const memberByKey = useMemo(() => {
    const map = new Map<string, PotMember>();
    pots.forEach(list => list.forEach(p => map.set(p.key, p)));
    return map;
  }, [pots]);

  const matchHasPoolAlready = (matchId: string, poolName: string) => {
    const other = slots.find(s => s.matchId === matchId && assignedSlotKeys.has(s.key));
    if (!other) return false;
    const otherMember = memberByKey.get(assignments.get(other.key)!);
    return otherMember?.poolName === poolName;
  };

  const assign = (memberKey: string, slotKey: string) => {
    setAssignments(prev => {
      const next = new Map(prev);
      // A slot or member can only hold one pairing — drop any existing
      // assignment on either side before setting the new one.
      for (const [k, v] of Array.from(next)) if (k === slotKey || v === memberKey) next.delete(k);
      next.set(slotKey, memberKey);
      return next;
    });
    setArmedMember(null);
  };
  const unassignSlot = (slotKey: string) => setAssignments(prev => { const next = new Map(prev); next.delete(slotKey); return next; });

  /** Random draw — lowest pot with undrawn members goes first (winners
   *  before runners-up, matching a real live draw ceremony's own order),
   *  prefers a slot that avoids re-pairing two teams from the SAME pool
   *  where an alternative exists, and biases rank 1 -> side A ("top") /
   *  rank 2 -> side B ("bottom") specifically — the convention asked for.
   *  Rank 3+ (3rd-place/wildcard pots) has no such top/bottom hierarchy,
   *  so it only ever applies clash-avoidance. */
  const drawNext = () => {
    for (const rank of sortedRanks) {
      const members = (pots.get(rank) ?? []).filter(p => !assignedMemberKeys.has(p.key));
      if (members.length === 0) continue;
      const member = members[Math.floor(Math.random() * members.length)];
      const candidates = slots.filter(s => s.expectedRank === rank && !assignedSlotKeys.has(s.key));
      if (candidates.length === 0) continue;
      const clashFree = candidates.filter(s => !matchHasPoolAlready(s.matchId, member.poolName));
      const pool = clashFree.length > 0 ? clashFree : candidates;
      const biasSide: 'A' | 'B' | null = rank === 1 ? 'A' : rank === 2 ? 'B' : null;
      const biased = biasSide ? pool.filter(s => s.side === biasSide) : [];
      const finalPool = biased.length > 0 ? biased : pool;
      const slot = finalPool[Math.floor(Math.random() * finalPool.length)];
      assign(member.key, slot.key);
      return;
    }
  };
  const drawAll = () => {
    // Draw one at a time rather than computing a whole arrangement up
    // front — each call re-reads the CURRENT assignment state, so this
    // naturally respects whatever's already been manually placed.
    let guard = slots.length + 1; // hard stop — never spin forever on a malformed bracket
    while (assignedSlotKeys.size + 1 <= slots.length && guard-- > 0) drawNext();
  };
  const resetAll = () => setAssignments(new Map());

  const apply = () => {
    assignments.forEach((memberKey, slotKey) => {
      const slot = slots.find(s => s.key === slotKey);
      const member = memberByKey.get(memberKey);
      if (!slot || !member) return;
      const oldPlaceholder = `${ordinal(member.rank)} ${member.poolName}`;
      updateMatch(slot.matchId, slot.side === 'A'
        ? { teamAId: member.team.id, teamAName: member.team.name, teamAShortName: member.team.shortName, teamAColor: member.team.color, teamALogo: member.team.logo }
        : { teamBId: member.team.id, teamBName: member.team.name, teamBShortName: member.team.shortName, teamBColor: member.team.color, teamBLogo: member.team.logo });
      useCanvasStore.getState().syncScoreboardTeamForFixture(slot.matchId, slot.side, oldPlaceholder, member.team);
    });
    onClose();
  };

  const allDrawn = slots.length > 0 && assignedSlotKeys.size === slots.length;

  return createPortal(
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal tm-draw-bracket-modal" onClick={e => e.stopPropagation()}>
        <h3 className="modal-title"><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Dices size={16} strokeWidth={2} /> Draw Entry Seeding</span></h3>
        {slots.length === 0 ? (
          <p style={{ fontSize: 13, color: 'var(--text-secondary)', margin: 0 }}>
            Nothing to draw yet — every pool feeding this bracket either hasn't finished, or its slots are already filled.
          </p>
        ) : (
          <>
            <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: 0, lineHeight: 1.4 }}>
              Click "Draw Next" for a live, one-at-a-time ceremony, or click a team then a slot to place it yourself. 1st-place finishers default to the top slot of a pairing, 2nd-place to the bottom — nothing changes on the real schedule until you press Apply.
            </p>
            <div className="tm-draw-bracket-cols">
              <div className="tm-draw-bracket-col">
                {sortedRanks.map(rank => (
                  <div key={rank} className="tm-draw-bracket-pot">
                    <div className="tm-draw-bracket-pot-title">Pot {rank} — {rank === 1 ? 'Winners' : rank === 2 ? 'Runners-up' : `${ordinal(rank)} Place`}</div>
                    {(pots.get(rank) ?? []).map(member => {
                      const isAssigned = assignedMemberKeys.has(member.key);
                      return (
                        <button
                          key={member.key}
                          type="button"
                          className={`tm-draw-bracket-chip${isAssigned ? ' tm-draw-bracket-chip--done' : ''}${armedMember === member.key ? ' tm-draw-bracket-chip--armed' : ''}`}
                          disabled={isAssigned}
                          onClick={() => setArmedMember(v => v === member.key ? null : member.key)}
                        >
                          <div style={{ width: 18, height: 18, flexShrink: 0 }}><ScheduleBadge logo={member.team.logo} color={member.team.color} /></div>
                          <span>{member.team.shortName || member.team.name}</span>
                          <span className="tm-draw-bracket-chip-pool">{member.poolName}</span>
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
              <div className="tm-draw-bracket-col">
                <div className="tm-draw-bracket-pot-title">Bracket Slots</div>
                {slots.map(slot => {
                  const memberKey = assignments.get(slot.key);
                  const member = memberKey ? memberByKey.get(memberKey) : undefined;
                  return (
                    <button
                      key={slot.key}
                      type="button"
                      className={`tm-draw-bracket-chip${member ? ' tm-draw-bracket-chip--done' : ''}`}
                      onClick={() => {
                        if (member) { unassignSlot(slot.key); return; }
                        if (armedMember) assign(armedMember, slot.key);
                      }}
                    >
                      {member && <div style={{ width: 18, height: 18, flexShrink: 0 }}><ScheduleBadge logo={member.team.logo} color={member.team.color} /></div>}
                      <span>{slot.label} · {slot.side} {member ? `— ${member.team.shortName || member.team.name}` : `(expects ${ordinal(slot.expectedRank)})`}</span>
                      {member && <RotateCcw size={11} strokeWidth={2} style={{ marginLeft: 'auto', flexShrink: 0 }} />}
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}
        <div className="modal-actions" style={{ flexWrap: 'wrap' }}>
          <button className="btn btn--ghost btn--small" onClick={onClose}><X size={13} strokeWidth={2} /> Cancel</button>
          {slots.length > 0 && (
            <>
              <button className="btn btn--small" onClick={resetAll} disabled={assignedSlotKeys.size === 0}>Reset</button>
              <button className="btn btn--small" onClick={drawNext} disabled={allDrawn}><Dices size={13} strokeWidth={2} /> Draw Next</button>
              <button className="btn btn--small" onClick={drawAll} disabled={allDrawn}>Draw All</button>
              <button className="btn btn--primary btn--small" onClick={apply} disabled={assignedSlotKeys.size === 0}><Check size={13} strokeWidth={2} /> Apply</button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
