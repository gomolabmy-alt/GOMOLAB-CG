// Pure derivation of a "whole schedule flow" graph (Pools -> Knockout ->
// Placements, one category at a time) from data already in the stores — no
// new persisted entity, nothing here ever mutates anything. Powers the
// Bracket tab's "Flow View" (src/components/ScheduleFlowView.tsx), which
// overlays this derived graph with the operator's local, unsaved edits and
// only ever writes back to the schedule on an explicit Save.
//
// Reuses the SAME helpers the rest of the bracket/auto-advance code already
// depends on (extractKnockoutStage, bareStageLabel, isPlaceholderTeamName,
// knockoutStageSize, computeStandings, findMatchWinner) rather than
// re-deriving any of that logic — see each import site for why.
import type { ScheduledMatch } from '../stores/matchScheduleStore';
import type { SavedTeam } from '../stores/teamDbStore';
import type { SavedMatchResult } from '../stores/matchResultsStore';
import type { TournamentSettings, SportType } from '../types/tournament';
import {
  PLACEHOLDER_COLOR, buildKnockoutSlotCandidates, ordinal, isPlacementRoundLabel,
  type PoolInfo, type ScheduleTeamRef,
} from './scheduleGen';
import {
  extractKnockoutStage, bareStageLabel, knockoutStageSize, isPlaceholderTeamName,
  computeStandings, findMatchWinner,
} from '../components/TournamentManager';

/** A single pool-rank or knockout-stage reference recognized in a match
 *  slot's current teamXName text (or its already-resolved team identity).
 *  Mirrors the shapes `placeholder()` in scheduleGen.ts produces — this is
 *  the read side of that same convention, not a new one. */
export type FlowRefKind = 'pool-rank' | 'wildcard' | 'knockout-ref' | 'team' | 'tbd' | 'bye' | 'unresolved-team';

export interface FlowTeamIdentity {
  id?: string; name: string; shortName?: string; color: string; logo?: string;
}

export interface FlowRef {
  kind: FlowRefKind;
  /** The literal placeholder/team-name text currently sitting in the slot. */
  text: string;
  team?: FlowTeamIdentity;
  /** Set when kind is 'pool-rank' or 'wildcard'. */
  pool?: { name: string; rank: number };
  /** Set when kind is 'knockout-ref' — the stage this references (by its
   *  bareStageLabel) and whether it's the winner or loser side. */
  knockoutRef?: { stageLabel: string; tier?: string; outcome: 'winner' | 'loser' };
}

export interface FlowPoolRank {
  rank: number;
  /** Real team name once the pool's round-robin is fully completed and
   *  this rank is decided; otherwise the plain ordinal ("1st"). Never reads
   *  SavedTeam.groupPosition — that's the Draw tool's own unrelated display
   *  slot, not a standings rank. */
  label: string;
  team?: FlowTeamIdentity;
}

export interface FlowPoolNode {
  kind: 'pool';
  id: string;
  name: string;
  size: number;
  finished: boolean;
  ranks: FlowPoolRank[];
  /** This pool's own round-robin fixtures, date-sorted — powers the "click
   *  to expand" detail list (round, teamA vs teamB, date/time/venue, score)
   *  in ScheduleFlowView. Purely for display there; never written back to. */
  fixtures: ScheduledMatch[];
}

export interface FlowMatchNode {
  kind: 'match';
  id: string;
  match: ScheduledMatch;
  stage: string;
  tier?: string;
  /** Display title for the node, e.g. "Quarterfinal 1" — bareStageLabel,
   *  tier-prefixed when this is a shared paired-tier stage. */
  label: string;
  slotA: FlowRef;
  slotB: FlowRef;
  /** Whether each side's current source is one this feature is willing to
   *  let the operator rewire — see legalSourcesFor's own doc comment for
   *  exactly which cases this covers and, just as importantly, which it
   *  deliberately does not. */
  slotAEditable: boolean;
  slotBEditable: boolean;
}

export type FlowNode = FlowPoolNode | FlowMatchNode;

export interface FlowEdge {
  id: string;
  sourceNodeId: string;
  /** Rank number (pool source) or 'winner'/'loser' (match source). */
  sourceHandle: string;
  targetMatchId: string;
  targetSide: 'A' | 'B';
  resolved: boolean;
}

export interface ScheduleFlowGraph {
  pools: FlowPoolNode[];
  matches: FlowMatchNode[];
  edges: FlowEdge[];
}

const POOL_RANK_RE = /^(\d+)(?:st|nd|rd|th)\s+(.+)$/;
const WILDCARD_RE = /^(?:(\d+)(?:st|nd|rd|th)\s+)?Best\s+(\d+)(?:st|nd|rd|th)$/;
const KNOCKOUT_REF_RE = /^(Winner|Loser) of (.+)$/;

/** A pool-rank placeholder's embedded pool name ("1st Pool A") doesn't
 *  always match Tournament.groups' own spelling byte-for-byte — confirmed
 *  against a real tournament's data: the group was named "POOL A" (all
 *  caps) but every knockout placeholder referencing it said "Pool A" (title
 *  case). Pool-stage fixtures themselves use the group's real spelling
 *  (their `group` field is copy of g.name directly), so this mismatch is
 *  specific to how the knockout placeholder TEXT happened to get typed,
 *  not a systemic issue — but it's exactly the kind of typo that keeps a
 *  pool from ever being found by name. Same leniency
 *  computeStandingsCore's own team-name matching already uses. */
export function normPoolName(name: string): string {
  return name.trim().toLowerCase();
}

/** Same completedAt-gated rule StandingsPanel.isScopeFinished and
 *  tournamentAutoAdvance.ts's Step 4 both already use: a pool only counts as
 *  decided once EVERY one of its pool-stage fixtures has a saved result. */
export function isPoolFinished(poolName: string, allMatches: ScheduledMatch[], tournamentId: string, category: string | undefined): boolean {
  const ms = allMatches.filter(m =>
    m.tournamentId === tournamentId && m.group === poolName &&
    (!category || m.category === category) && !extractKnockoutStage(m)
  );
  return ms.length > 0 && ms.every(m => !!m.completedAt);
}

function buildPoolNode(
  pool: PoolInfo,
  ctx: { teams: SavedTeam[]; results: SavedMatchResult[]; settings: TournamentSettings; sport?: SportType; allMatches: ScheduledMatch[]; tournamentId: string; category?: string },
): FlowPoolNode {
  const finished = isPoolFinished(pool.name, ctx.allMatches, ctx.tournamentId, ctx.category);
  const ranks: FlowPoolRank[] = [];
  if (finished) {
    const poolTeams = ctx.teams.filter(t => t.group === pool.name);
    const standings = computeStandings(poolTeams, ctx.results, ctx.settings, ctx.sport);
    for (let rank = 1; rank <= pool.size; rank++) {
      const row = standings[rank - 1];
      ranks.push(row
        ? { rank, label: row.shortName || row.name, team: { id: row.teamId, name: row.name, shortName: row.shortName, color: row.color, logo: row.logo } }
        : { rank, label: ordinal(rank) });
    }
  } else {
    for (let rank = 1; rank <= pool.size; rank++) ranks.push({ rank, label: ordinal(rank) });
  }
  const fixtures = ctx.allMatches
    .filter(m => m.group === pool.name && !extractKnockoutStage(m))
    .sort((a, b) => (a.sortIndex ?? 0) - (b.sortIndex ?? 0) || a.date.localeCompare(b.date));
  return { kind: 'pool', id: `pool:${pool.name}`, name: pool.name, size: pool.size, finished, ranks, fixtures };
}

/** Parses a match slot's CURRENT text/identity into a FlowRef — the read
 *  side of the placeholder() convention in scheduleGen.ts. An empty/missing
 *  name is a bye; a real resolved team (teamXId set, text no longer matches
 *  any placeholder shape) is reported as 'team' with no traced source edge —
 *  see this module's own file-level doc comment on why a resolved slot's
 *  origin is never reconstructed by guessing. */
export function parseSlotRef(name: string | undefined, teamId: string | undefined, shortName: string | undefined, color: string, logo: string | undefined): FlowRef {
  if (!name || !name.trim()) return { kind: 'bye', text: '' };
  if (name === 'TBD') return { kind: 'tbd', text: name };
  if (teamId) return { kind: 'team', text: name, team: { id: teamId, name, shortName, color, logo } };
  const wildcard = WILDCARD_RE.exec(name);
  if (wildcard) {
    // Best-Nth wildcards reference a cross-pool rank, not one specific
    // pool — recorded as pool name '*' (no single pool owns this rank) so
    // the UI can still label it distinctly from a plain pool-rank edge.
    return { kind: 'wildcard', text: name, pool: { name: '*', rank: parseInt(wildcard[2], 10) } };
  }
  const poolRank = POOL_RANK_RE.exec(name);
  if (poolRank) return { kind: 'pool-rank', text: name, pool: { name: poolRank[2], rank: parseInt(poolRank[1], 10) } };
  const ref = KNOCKOUT_REF_RE.exec(name);
  if (ref) {
    const outcome = ref[1] === 'Winner' ? 'winner' : 'loser';
    const label = ref[2];
    // Tier-prefixed paired-QF form ("Winner of Cup/Plate Quarterfinal 1")
    // — split the leading "{tier} " off the referenced label, same
    // convention tournamentAutoAdvance.ts's pairedQfMatches resolution and
    // BracketView.tsx's feederIdx matching both already assume.
    const tierSplit = label.match(/^(.+?\/.+?) (.+)$/);
    return tierSplit
      ? { kind: 'knockout-ref', text: name, knockoutRef: { stageLabel: tierSplit[2], tier: tierSplit[1], outcome } }
      : { kind: 'knockout-ref', text: name, knockoutRef: { stageLabel: label, outcome } };
  }
  // Doesn't match any known placeholder shape and has no id — a hand-typed
  // or imported team name the operator entered directly, never resolved
  // through the placeholder pipeline at all.
  return { kind: 'unresolved-team', text: name };
}

/** Groups knockout-scoped matches by tier bucket then by stage, sorted
 *  largest-stage-first (same arithmetic findBracketFlowIssues already uses
 *  for gap detection) — shared by the node-builder and legalSourcesFor so
 *  both agree on what "the immediately preceding stage" means. */
export function bucketByTierThenStage(matches: ScheduledMatch[]): Map<string, [string, ScheduledMatch[]][]> {
  const byTier = new Map<string, Map<string, ScheduledMatch[]>>();
  for (const m of matches) {
    const stage = extractKnockoutStage(m);
    if (!stage) continue;
    const tier = m.tier ?? '';
    if (!byTier.has(tier)) byTier.set(tier, new Map());
    const inner = byTier.get(tier)!;
    if (!inner.has(stage)) inner.set(stage, []);
    inner.get(stage)!.push(m);
  }
  const result = new Map<string, [string, ScheduledMatch[]][]>();
  for (const [tier, stageMap] of byTier) {
    result.set(tier, Array.from(stageMap.entries()).sort((a, b) => knockoutStageSize(b[0]) - knockoutStageSize(a[0])));
  }
  return result;
}

/** Whether a slot is safe to offer a "rewire its source" edit for — NOT the
 *  same question as "is this slot currently a placeholder". The real
 *  constraint is which resolution path tournamentAutoAdvance.ts actually
 *  uses for this stage:
 *   - A paired-tier Quarterfinal ("Cup/Plate") and a placement-ladder stage
 *     ("9th-12th Placing") resolve by EXACT TEXT MATCH against
 *     "Winner of X"/"Loser of X" — rewriting that text to point at a
 *     different match is genuinely honored.
 *   - Every other (generic, plain-sequential) knockout stage resolves by
 *     POSITION ONLY (matchIndexOf/Math.floor(k/2)) — it never reads the
 *     slot's own text to decide which match feeds it, only whether the
 *     slot still looks like *some* placeholder (safe to overwrite). Writing
 *     "Winner of Quarterfinal 3" into a slot structurally fed by
 *     Quarterfinal 1 would display that way right up until Quarterfinal 1
 *     actually finishes — at which point auto-advance silently overwrites
 *     it back to Quarterfinal 1's winner, discarding the edit with no
 *     warning. Offering that edit would be worse than not offering it at
 *     all, so generic continuation slots are shown (connected, for display)
 *     but never offered a rewire control. The entry stage (pool ranks) is
 *     the one generic-stage exception: Step 4 DOES resolve those by
 *     re-reading the slot's current text every time, so rewiring a pool
 *     rank is genuinely honored. */
function isGenericContinuationSlot(ref: FlowRef, isEntryStage: boolean, isPairedOrPlacement: boolean): boolean {
  if (isEntryStage || isPairedOrPlacement) return false;
  return ref.kind === 'knockout-ref' || ref.kind === 'team' || ref.kind === 'tbd';
}

/** Derives the one edge a slot's ref implies, or null if it's a 'team'/
 *  'unresolved-team'/'tbd'/'bye' (no traced source — see parseSlotRef's own
 *  doc comment on why a resolved slot's origin is never reconstructed by
 *  guessing). Shared by buildScheduleFlowGraph (the base, saved graph) and
 *  ScheduleFlowView's own draft overlay (recomputing just the ONE edge a
 *  pending, not-yet-saved rewire would produce), so both agree on exactly
 *  how a ref maps to an edge. */
export function deriveEdgeForRef(
  ref: FlowRef, targetMatchId: string, targetSide: 'A' | 'B', targetTier: string | undefined,
  poolByName: Map<string, FlowPoolNode>, knockoutMatches: ScheduledMatch[],
  nextEdgeId: () => string,
): FlowEdge | null {
  if (ref.kind === 'pool-rank' || ref.kind === 'wildcard') {
    const pool = ref.pool!.name === '*' ? undefined : poolByName.get(normPoolName(ref.pool!.name));
    if (!pool) return null;
    return { id: nextEdgeId(), sourceNodeId: pool.id, sourceHandle: String(ref.pool!.rank), targetMatchId, targetSide, resolved: false };
  }
  if (ref.kind === 'knockout-ref') {
    // A plain "Winner of Semifinal 1" (no tier prefix) is AMBIGUOUS on its
    // own — a Cup/Plate/Bowl/Shield tournament reuses the exact same bare
    // stage labels in every tier (confirmed against a real tournament's
    // schedule: Cup's, Plate's and Bowl's Finals all literally say "Winner
    // of Semifinal 1"/"Winner of Semifinal 2", nothing else). The ONLY
    // tier info in that case is which tier is asking — so fall back to the
    // TARGET match's own tier, and only trust ref.knockoutRef.tier itself
    // for the one case that genuinely carries an explicit tier in its own
    // text: the paired-QF form ("Winner of Cup/Plate Quarterfinal 1"),
    // where the referenced match's tier is the COMBINED "Cup/Plate", not
    // the target's own pure tier ("Cup"). Without this, every tier's own
    // same-named stage silently resolved to whichever tier's match
    // happened to sit first in the array — a real, confirmed bug.
    const wantedTier = ref.knockoutRef!.tier ?? targetTier;
    const sourceMatch = knockoutMatches.find(sm =>
      sm.id !== targetMatchId && bareStageLabel(sm) === ref.knockoutRef!.stageLabel && sm.tier === wantedTier
    );
    if (!sourceMatch) return null;
    return { id: nextEdgeId(), sourceNodeId: sourceMatch.id, sourceHandle: ref.knockoutRef!.outcome, targetMatchId, targetSide, resolved: false };
  }
  return null;
}

export interface BuildFlowGraphInput {
  /** Knockout-stage matches only, already category/tier-scoped — the exact
   *  same `matches` BracketPanel already passes to BracketView/
   *  findBracketFlowIssues. */
  knockoutMatches: ScheduledMatch[];
  /** EVERY match in this category (pool-stage included) — needed to decide
   *  whether a pool's round-robin is actually finished. */
  allCategoryMatches: ScheduledMatch[];
  /** This category's pools, e.g. BracketPanel.categoryPools. */
  pools: PoolInfo[];
  teams: SavedTeam[];
  results: SavedMatchResult[];
  settings: TournamentSettings;
  sport?: SportType;
  tournamentId: string;
  category?: string;
}

export function buildScheduleFlowGraph(input: BuildFlowGraphInput): ScheduleFlowGraph {
  const poolCtx = { teams: input.teams, results: input.results, settings: input.settings, sport: input.sport, allMatches: input.allCategoryMatches, tournamentId: input.tournamentId, category: input.category };
  const pools = input.pools.map(p => buildPoolNode(p, poolCtx));
  const poolByName = new Map(pools.map(p => [normPoolName(p.name), p]));

  const buckets = bucketByTierThenStage(input.knockoutMatches);
  const stageOfMatch = new Map<string, { tier: string; stageIdx: number; stageList: [string, ScheduledMatch[]][] }>();
  for (const [tier, stageList] of buckets) {
    stageList.forEach(([, ms], stageIdx) => ms.forEach(m => stageOfMatch.set(m.id, { tier, stageIdx, stageList })));
  }

  const matchNodes: FlowMatchNode[] = [];
  const edges: FlowEdge[] = [];
  let edgeSeq = 0;

  for (const m of input.knockoutMatches) {
    const stage = extractKnockoutStage(m)!;
    const info = stageOfMatch.get(m.id)!;
    // bucketByTierThenStage sorts LARGEST size first (Quarterfinal(8) ->
    // Semifinal(4) -> Final(2)) — the ENTRY stage (fed by pools, not by
    // another knockout stage) is the one with the LARGEST size, i.e. index 0.
    const entryStage = info.stageIdx === 0;
    const isPairedOrPlacement = !!m.tier?.includes('/') || isPlacementRoundLabel(stage);
    const tierLabel = m.tier && !isPlacementRoundLabel(m.tier) ? `${m.tier} ${bareStageLabel(m)}` : bareStageLabel(m);

    const slotA = parseSlotRef(m.teamAName, m.teamAId, m.teamAShortName, m.teamAColor, m.teamALogo);
    const slotB = parseSlotRef(m.teamBName, m.teamBId, m.teamBShortName, m.teamBColor, m.teamBLogo);
    const slotAEditable = entryStage || isPairedOrPlacement || !isGenericContinuationSlot(slotA, entryStage, isPairedOrPlacement);
    const slotBEditable = entryStage || isPairedOrPlacement || !isGenericContinuationSlot(slotB, entryStage, isPairedOrPlacement);

    matchNodes.push({
      kind: 'match', id: m.id, match: m, stage, tier: m.tier, label: tierLabel,
      slotA, slotB, slotAEditable, slotBEditable,
    });

    for (const [side, ref] of [['A', slotA], ['B', slotB]] as const) {
      const edge = deriveEdgeForRef(ref, m.id, side, m.tier, poolByName, input.knockoutMatches, () => `e${edgeSeq++}`);
      if (edge) edges.push(edge);
    }
  }

  // Mark an edge "resolved" once its target slot already holds a decided
  // team identity AND the source side it came from is itself decided (a
  // pool rank with a real team, or a match with an actual winner/loser) —
  // purely cosmetic (solid vs. dashed in the UI), never used to gate an edit.
  for (const e of edges) {
    const targetMatch = matchNodes.find(n => n.id === e.targetMatchId)!;
    const targetRef = e.targetSide === 'A' ? targetMatch.slotA : targetMatch.slotB;
    e.resolved = targetRef.kind === 'team';
  }

  return { pools, matches: matchNodes, edges };
}

export interface FlowLegalSource {
  kind: 'pool-rank' | 'wildcard' | 'knockout-ref' | 'tbd';
  /** Canonical text to write into teamXName on Save. */
  text: string;
  /** Display label for the picker. */
  label: string;
}

/** What a slot may be rewired to, for a slot `legalSourcesFor` reports as
 *  editable (see FlowMatchNode.slotAEditable/slotBEditable and
 *  isGenericContinuationSlot's own doc comment for which slots that is). */
export function legalSourcesFor(
  target: ScheduledMatch,
  side: 'A' | 'B',
  ctx: { knockoutMatches: ScheduledMatch[]; rankCandidates: string[] },
): FlowLegalSource[] {
  const stage = extractKnockoutStage(target);
  if (!stage) return [];
  const buckets = bucketByTierThenStage(ctx.knockoutMatches);
  const stageList = buckets.get(target.tier ?? '') ?? [];
  const myIdx = stageList.findIndex(([name]) => name === stage);
  const sources: FlowLegalSource[] = [{ kind: 'tbd', text: 'TBD', label: '— TBD —' }];

  if (myIdx <= 0) {
    // Entry stage — every pool-rank this category's pools can actually
    // supply (ctx.rankCandidates already filters by each pool's own size —
    // see BracketPanel.rankCandidates, built via buildKnockoutSlotCandidates).
    for (const name of ctx.rankCandidates) sources.push({ kind: 'pool-rank', text: name, label: name });
    return sources;
  }

  const [, precedingMatches] = stageList[myIdx - 1];
  const isPaired = !!target.tier?.includes('/');
  for (const pm of precedingMatches) {
    const label = bareStageLabel(pm);
    const refText = isPaired ? `${target.tier} ${label}` : label;
    sources.push({ kind: 'knockout-ref', text: `Winner of ${refText}`, label: `Winner of ${label}` });
    sources.push({ kind: 'knockout-ref', text: `Loser of ${refText}`, label: `Loser of ${label}` });
  }
  return sources;
}

/** The patch Save should apply for one rewired slot — mirrors the exact
 *  shapes BracketView.tsx's own resetToTBD/pickManualTeam already write, so
 *  nothing new needs to be taught to tournamentAutoAdvance.ts. Clears
 *  teamXId (a placeholder/TBD is never "resolved") and resets color to
 *  PLACEHOLDER_COLOR. Also clears teamXPlaceholder — tournamentAutoAdvance's
 *  Step 4 gates purely on THAT field's presence (`if (side === 'A' ?
 *  m.teamAPlaceholder : m.teamBPlaceholder) continue`), not on
 *  knockoutManualFill directly — leaving a stale one behind would silently
 *  block the very reference just rewired here from ever auto-resolving. A
 *  direct team pick is a separate call (BracketView.pickManualTeam's own
 *  shape — this helper only covers the placeholder/TBD case, since a team
 *  pick already has its own established call site to reuse directly). */
export function placeholderPatch(side: 'A' | 'B', text: string): Partial<ScheduledMatch> {
  return side === 'A'
    ? { teamAId: undefined, teamAName: text, teamAShortName: undefined, teamAColor: PLACEHOLDER_COLOR, teamALogo: undefined, teamAPlaceholder: undefined }
    : { teamBId: undefined, teamBName: text, teamBShortName: undefined, teamBColor: PLACEHOLDER_COLOR, teamBLogo: undefined, teamBPlaceholder: undefined };
}
