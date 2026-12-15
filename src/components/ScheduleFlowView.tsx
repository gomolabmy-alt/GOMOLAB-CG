import { useMemo, useState, useCallback, useEffect } from 'react';
import {
  ReactFlow, ReactFlowProvider, Background, Controls, Handle, Position, useNodesState,
  type Node, type Edge, type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Check, RotateCcw, Pencil, AlertTriangle, ChevronDown, ChevronRight } from 'lucide-react';
import { useMatchScheduleStore, type ScheduledMatch } from '../stores/matchScheduleStore';
import type { SavedTeam } from '../stores/teamDbStore';
import type { SavedMatchResult } from '../stores/matchResultsStore';
import type { TournamentSettings, SportType } from '../types/tournament';
import { PLACEHOLDER_COLOR, tierRank, type PoolInfo } from '../lib/scheduleGen';
import {
  buildScheduleFlowGraph, bucketByTierThenStage, legalSourcesFor, placeholderPatch, parseSlotRef, deriveEdgeForRef, normPoolName,
  type ScheduleFlowGraph, type FlowPoolNode, type FlowMatchNode, type FlowRef, type FlowLegalSource,
} from '../lib/scheduleFlowGraph';
import { ScheduleBadge, bareStageLabel, knockoutStageSize, isPow2Stage, computeBracketCenters, BRACKET_MATCH_H, BRACKET_BASE_GAP } from './TournamentManager';

export interface ScheduleFlowViewProps {
  /** Every knockout-stage match for this category, EVERY tier at once — the
   *  whole point of this view is showing the whole flow in one diagram, not
   *  one tier at a time (that's what the plain Bracket tab is for). */
  knockoutMatches: ScheduledMatch[];
  /** Every match in this category, pool-stage included — needed to decide
   *  whether a pool's round-robin is actually finished yet, and to list a
   *  pool's own fixtures in its expanded detail view. */
  allCategoryMatches: ScheduledMatch[];
  pools: PoolInfo[];
  /** Every real pool-rank string this category's pools can supply, e.g.
   *  BracketPanel.rankCandidates — powers an entry slot's rewire picker. */
  rankCandidates: string[];
  teams: SavedTeam[];
  results: SavedMatchResult[];
  settings: TournamentSettings;
  sport?: SportType;
  tournamentId: string;
  category?: string;
  /** matchId -> display number (e.g. "QF1"), same map every other tab
   *  already shows via useMatchNumbers() — reused here rather than
   *  recomputed, so a match's number never drifts between views. */
  matchNumbers: Map<string, string>;
}

const COL_W = 220;
const COL_GAP = 70;
const POOL_COL_W = 190;
const POOL_COL_GAP = 90;
const RANK_ROW_H = 28;
const POOL_HEADER_H = 34;
const MATCH_NODE_H = 112;
const ROW_GAP = 22;
const LANE_GAP = 36;

function fmtDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-US', { day: 'numeric', month: 'short' });
}

/** A slot's pending, not-yet-saved change — 'rewire' repoints which pool/
 *  match feeds it (see legalSourcesFor's own editability rules); 'rename'
 *  only retypes the displayed name, leaving id/color/logo untouched, for
 *  when a slot already holds a real team and the operator just wants to
 *  correct/rename it rather than change what feeds it. Keyed
 *  `${matchId}:${side}` — local to this view, never written to the
 *  schedule store until Save. */
interface SlotDraft { kind: 'rewire' | 'rename'; text: string }
/** A match's own date/time/venue/title edits — keyed by matchId (both sides
 *  share one fixture's schedule fields, unlike SlotDraft above). stageTitle
 *  is the SAME cosmetic-only override BracketView's column-rename already
 *  uses (ScheduledMatch.stageTitle) — never the raw round/group fields the
 *  bracket-tree logic actually keys off; `round` is its pool-stage
 *  counterpart — safe to edit directly there since a pool-stage fixture's
 *  `round` text ("Round 1") is never parsed by the bracket-tree logic,
 *  only by display/sort, unlike a knockout fixture's `round`. */
interface FieldDraft { date?: string; time?: string; venue?: string; stageTitle?: string; round?: string }

interface PoolNodeData extends Record<string, unknown> {
  pool: FlowPoolNode;
  expanded: boolean;
  onToggleExpand: () => void;
  slotDrafts: Map<string, SlotDraft>;
  fieldDrafts: Map<string, FieldDraft>;
  onSlotEdit: (matchId: string, side: 'A' | 'B', kind: 'rewire' | 'rename', text: string) => void;
  onClearSlotDraft: (matchId: string, side: 'A' | 'B') => void;
  onEditField: (matchId: string, patch: FieldDraft) => void;
}
interface MatchNodeData extends Record<string, unknown> {
  node: FlowMatchNode;
  matchNumber?: string;
  effA: FlowRef;
  effB: FlowRef;
  draftA?: SlotDraft;
  draftB?: SlotDraft;
  legalA: FlowLegalSource[];
  legalB: FlowLegalSource[];
  fieldDraft?: FieldDraft;
  expanded: boolean;
  onToggleExpand: () => void;
  onSlotEdit: (matchId: string, side: 'A' | 'B', kind: 'rewire' | 'rename', text: string) => void;
  onClearSlotDraft: (matchId: string, side: 'A' | 'B') => void;
  onEditField: (matchId: string, patch: FieldDraft) => void;
}

const CUSTOM_OPTION = '\u0000__custom__';

function refLabel(ref: FlowRef): string {
  if (ref.kind === 'bye') return 'BYE';
  if (ref.kind === 'tbd') return 'TBD';
  return ref.text;
}

function SlotRow({ side, label, legalSources, draft, onApply, onClear }: {
  side: 'A' | 'B';
  label: string;
  /** Empty = nothing to rewire to (see legalSourcesFor) — renaming is still
   *  always offered regardless, since it never risks the "auto-advance
   *  silently reverts it" trap a structural rewire can (see
   *  scheduleFlowGraph.ts's own isGenericContinuationSlot doc comment). */
  legalSources: FlowLegalSource[];
  draft?: SlotDraft;
  onApply: (kind: 'rewire' | 'rename', text: string) => void;
  onClear: () => void;
}) {
  const [editing, setEditing] = useState(false);
  // True once the operator has specifically chosen "Type a custom name…"
  // from the dropdown (or there was nothing to pick from in the first
  // place) — separate from `editing` so choosing that option actually
  // SWAPS the control to a text input instead of leaving the select
  // rendered with nothing visibly different having happened.
  const [customMode, setCustomMode] = useState(false);
  const commitCustom = (text: string) => {
    if (text.trim()) onApply('rename', text.trim());
    setEditing(false); setCustomMode(false);
  };
  return (
    <div className={`tm-flow-slot${draft ? ' tm-flow-slot--draft' : ''}`}>
      <Handle type="target" position={Position.Left} id={`slot${side}`} className="tm-flow-handle" />
      {editing ? (
        legalSources.length > 0 && !customMode ? (
          <select
            autoFocus
            className="tm-flow-slot-select"
            defaultValue=""
            onChange={e => {
              if (e.target.value === CUSTOM_OPTION) { setCustomMode(true); return; }
              if (e.target.value) onApply('rewire', e.target.value);
              setEditing(false);
            }}
            onBlur={() => setEditing(false)}
          >
            <option value="" disabled>— pick a source —</option>
            {legalSources.map(s => <option key={s.text} value={s.text}>{s.label}</option>)}
            <option value={CUSTOM_OPTION}>✎ Type a custom name…</option>
          </select>
        ) : (
          <input
            autoFocus
            className="tm-flow-slot-select"
            placeholder="Team name…"
            defaultValue={label}
            onBlur={e => commitCustom(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') commitCustom(e.currentTarget.value);
              else if (e.key === 'Escape') { setEditing(false); setCustomMode(false); }
            }}
          />
        )
      ) : (
        <span className="tm-flow-slot-label" title={label}>{label}</span>
      )}
      {!editing && (
        <button type="button" className="tm-flow-slot-btn" title="Rewire this slot's source, or rename the team in it" onClick={() => setEditing(true)}>
          <Pencil size={11} strokeWidth={2} />
        </button>
      )}
      {draft && (
        <button type="button" className="tm-flow-slot-btn" title="Discard this pending change" onClick={onClear}>
          <RotateCcw size={11} strokeWidth={2} />
        </button>
      )}
    </div>
  );
}

/** Small inline date/time/venue/+one-more-field editor, shared by the match
 *  and pool expanded views — commits on blur, same convention every other
 *  inline edit in this app (EditableStageTitle, etc.) already uses. The
 *  fourth field differs by context: a knockout match edits `stageTitle`
 *  (cosmetic column-title override — never the real `round`/`group`, which
 *  the bracket-tree logic parses); a pool-stage fixture edits `round`
 *  directly instead, since that text is never parsed by anything beyond
 *  display/sort order for a pool-stage fixture. */
function FieldEditor({ date, time, venue, extraLabel, extraValue, extraKey, extraPlaceholder, onChange }: {
  date: string; time?: string; venue?: string;
  extraLabel: string; extraValue?: string; extraKey: 'stageTitle' | 'round'; extraPlaceholder?: string;
  onChange: (patch: FieldDraft) => void;
}) {
  return (
    <div className="tm-flow-fields">
      <label className="tm-flow-field"><span>Date</span><input type="date" defaultValue={date} onBlur={e => { if (e.target.value !== date) onChange({ date: e.target.value }); }} /></label>
      <label className="tm-flow-field"><span>Time</span><input type="time" defaultValue={time ?? ''} onBlur={e => { if (e.target.value !== (time ?? '')) onChange({ time: e.target.value || undefined }); }} /></label>
      <label className="tm-flow-field"><span>Venue</span><input type="text" defaultValue={venue ?? ''} placeholder="—" onBlur={e => { if (e.target.value !== (venue ?? '')) onChange({ venue: e.target.value || undefined }); }} /></label>
      <label className="tm-flow-field"><span>{extraLabel}</span><input type="text" defaultValue={extraValue ?? ''} placeholder={extraPlaceholder} onBlur={e => { if (e.target.value !== (extraValue ?? '')) onChange({ [extraKey]: e.target.value || undefined }); }} /></label>
    </div>
  );
}

/** Pool-stage fixture rename — same mechanism as a knockout slot's free-
 *  text rename (SlotRow's "Type a custom name…" path), just without the
 *  dropdown-of-legal-sources half, since a pool-stage fixture's two sides
 *  are always real teams already (nothing to rewire a "source" to). */
function TeamNameField({ label, value, draft, onApply, onClear }: {
  label: string; value: string; draft?: SlotDraft; onApply: (text: string) => void; onClear: () => void;
}) {
  const [editing, setEditing] = useState(false);
  return editing ? (
    <input
      autoFocus className="tm-flow-slot-select" defaultValue={value}
      onBlur={e => { if (e.target.value.trim() && e.target.value.trim() !== value) onApply(e.target.value.trim()); setEditing(false); }}
      onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') setEditing(false); }}
    />
  ) : (
    <label className="tm-flow-field">
      <span>{label}</span>
      <span className="tm-flow-field-value" title={value}>{value}</span>
      <button type="button" className="tm-flow-slot-btn" title="Rename this team" onClick={() => setEditing(true)}><Pencil size={10} strokeWidth={2} /></button>
      {draft && <button type="button" className="tm-flow-slot-btn" title="Discard this pending change" onClick={onClear}><RotateCcw size={10} strokeWidth={2} /></button>}
    </label>
  );
}

function MatchNodeComponent({ data }: NodeProps<Node<MatchNodeData>>) {
  const { node, matchNumber, effA, effB, draftA, draftB, legalA, legalB, fieldDraft, expanded, onToggleExpand, onSlotEdit, onClearSlotDraft, onEditField } = data;
  const m = node.match;
  const date = fieldDraft?.date ?? m.date;
  const time = fieldDraft?.time ?? m.time;
  const venue = fieldDraft?.venue ?? m.venue;
  const stageTitle = fieldDraft?.stageTitle ?? m.stageTitle;
  const metaParts = [matchNumber, fmtDate(date), time, venue].filter((p): p is string => !!p);
  return (
    <div className="tm-flow-node tm-flow-node--match">
      {/* This match's own two OUTPUTS — distinct from the slotA/slotB
          INPUT handles each SlotRow renders below. A later match's
          "Winner of X"/"Loser of X" edge connects to one of these, never
          to slotA/slotB (those only ever receive, never send). */}
      <Handle type="source" position={Position.Right} id="winner" className="tm-flow-handle" style={{ top: '30%' }} title="Winner" />
      <Handle type="source" position={Position.Right} id="loser" className="tm-flow-handle" style={{ top: '70%' }} title="Loser" />
      <div className="tm-flow-node-title tm-flow-node-title--clickable" onClick={onToggleExpand}>
        {expanded ? <ChevronDown size={12} strokeWidth={2} /> : <ChevronRight size={12} strokeWidth={2} />}
        <span>{stageTitle || node.label}</span>
      </div>
      {metaParts.length > 0 && (
        <div className="tm-flow-node-meta" title={metaParts.join(' · ')}>{metaParts.join(' · ')}</div>
      )}
      <SlotRow side="A" label={refLabel(effA)} legalSources={legalA} draft={draftA}
        onApply={(kind, text) => onSlotEdit(node.id, 'A', kind, text)} onClear={() => onClearSlotDraft(node.id, 'A')} />
      <SlotRow side="B" label={refLabel(effB)} legalSources={legalB} draft={draftB}
        onApply={(kind, text) => onSlotEdit(node.id, 'B', kind, text)} onClear={() => onClearSlotDraft(node.id, 'B')} />
      {expanded && (
        <FieldEditor date={date} time={time} venue={venue}
          extraLabel="Round title" extraValue={stageTitle} extraKey="stageTitle" extraPlaceholder="(default)"
          onChange={patch => onEditField(node.id, patch)} />
      )}
    </div>
  );
}

function PoolNodeComponent({ data }: NodeProps<Node<PoolNodeData>>) {
  const { pool, expanded, onToggleExpand, slotDrafts, fieldDrafts, onSlotEdit, onClearSlotDraft, onEditField } = data;
  return (
    <div className="tm-flow-node tm-flow-node--pool">
      <div className="tm-flow-node-title tm-flow-node-title--clickable" onClick={onToggleExpand}>
        {expanded ? <ChevronDown size={12} strokeWidth={2} /> : <ChevronRight size={12} strokeWidth={2} />}
        <span>{pool.name}</span>
        {!pool.finished && <span className="tm-flow-node-subtitle"> (in progress)</span>}
      </div>
      {pool.ranks.map(r => (
        <div key={r.rank} className="tm-flow-pool-rank">
          {r.team && <ScheduleBadge logo={r.team.logo} color={r.team.color} />}
          <span className="tm-flow-pool-rank-label">{pool.finished ? '' : `${r.rank}.`} {r.label}</span>
          <Handle type="source" position={Position.Right} id={String(r.rank)} className="tm-flow-handle" />
        </div>
      ))}
      {expanded && (
        <div className="tm-flow-pool-fixtures">
          {pool.fixtures.length === 0 ? (
            <div className="tm-flow-pool-fixture-empty">No fixtures yet</div>
          ) : pool.fixtures.map(f => (
            <PoolFixtureRow key={f.id} fixture={f}
              fieldDraft={fieldDrafts.get(f.id)} draftA={slotDrafts.get(`${f.id}:A`)} draftB={slotDrafts.get(`${f.id}:B`)}
              onSlotEdit={onSlotEdit} onClearSlotDraft={onClearSlotDraft} onEditField={onEditField} />
          ))}
        </div>
      )}
    </div>
  );
}

/** One pool-stage fixture, with its own local expand toggle for editing —
 *  separate from the pool node's own expand (that one reveals this LIST;
 *  this one reveals one fixture's edit fields) so opening the pool doesn't
 *  dump every fixture's inputs on screen at once. */
function PoolFixtureRow({ fixture, fieldDraft, draftA, draftB, onSlotEdit, onClearSlotDraft, onEditField }: {
  fixture: ScheduledMatch; fieldDraft?: FieldDraft; draftA?: SlotDraft; draftB?: SlotDraft;
  onSlotEdit: (matchId: string, side: 'A' | 'B', kind: 'rewire' | 'rename', text: string) => void;
  onClearSlotDraft: (matchId: string, side: 'A' | 'B') => void;
  onEditField: (matchId: string, patch: FieldDraft) => void;
}) {
  const [editing, setEditing] = useState(false);
  const f = fixture;
  const date = fieldDraft?.date ?? f.date;
  const time = fieldDraft?.time ?? f.time;
  const venue = fieldDraft?.venue ?? f.venue;
  const round = fieldDraft?.round ?? f.round;
  const teamAName = draftA?.text ?? f.teamAShortName ?? f.teamAName;
  const teamBName = f.teamBName ? (draftB?.text ?? f.teamBShortName ?? f.teamBName) : '';
  const score = f.completedAt ? `${f.scoreA ?? 0}–${f.scoreB ?? 0}` : null;
  return (
    <div className="tm-flow-pool-fixture">
      <div className="tm-flow-pool-fixture-round tm-flow-node-title--clickable" onClick={() => setEditing(v => !v)}>
        {editing ? <ChevronDown size={10} strokeWidth={2} /> : <ChevronRight size={10} strokeWidth={2} />} {round}
      </div>
      <div className="tm-flow-pool-fixture-teams">
        <span>{teamAName}</span>
        {score ? <span className="tm-flow-pool-fixture-score">{score}</span> : <span className="tm-flow-pool-fixture-vs">vs</span>}
        <span>{teamBName || 'BYE'}</span>
      </div>
      {!editing && <div className="tm-flow-pool-fixture-meta">{fmtDate(date)}{time ? ` · ${time}` : ''}{venue ? ` · ${venue}` : ''}</div>}
      {editing && (
        <>
          <TeamNameField label="Team A" value={f.teamAName} draft={draftA} onApply={text => onSlotEdit(f.id, 'A', 'rename', text)} onClear={() => onClearSlotDraft(f.id, 'A')} />
          {f.teamBName && (
            <TeamNameField label="Team B" value={f.teamBName} draft={draftB} onApply={text => onSlotEdit(f.id, 'B', 'rename', text)} onClear={() => onClearSlotDraft(f.id, 'B')} />
          )}
          <FieldEditor date={date} time={time} venue={venue} extraLabel="Round" extraValue={round} extraKey="round" onChange={patch => onEditField(f.id, patch)} />
        </>
      )}
    </div>
  );
}

const nodeTypes = { poolNode: PoolNodeComponent, matchNode: MatchNodeComponent };

/** Lays out pools in one left column, then each tier as its own horizontal
 *  lane progressing left-to-right through its own stages (a tier's own
 *  ENTRY stage is always its lane's first column, regardless of what that
 *  stage happens to be named — see scheduleFlowGraph.ts's own note on why
 *  "preceding stage" is computed per-tier). Lanes stack vertically in
 *  tierRank order so Cup sits above Plate above Bowl, matching the tab
 *  order the plain Bracket tab already uses. Positions computed here are
 *  only the DEFAULT — the operator can drag any node afterwards (see
 *  ScheduleFlowView's own position-preserving merge), so this only ever
 *  runs again (and only for nodes the operator hasn't touched) when the
 *  underlying graph itself changes. */
function layoutGraph(graph: ScheduleFlowGraph): Node[] {
  const nodes: Node[] = [];
  let poolY = 0;
  for (const pool of graph.pools) {
    nodes.push({ id: pool.id, type: 'poolNode', position: { x: 0, y: poolY }, data: {} });
    poolY += POOL_HEADER_H + pool.size * RANK_ROW_H + POOL_COL_GAP;
  }

  const matchById = new Map(graph.matches.map(n => [n.id, n]));
  const buckets = bucketByTierThenStage(graph.matches.map(n => n.match));
  const tiers = Array.from(buckets.keys()).sort((a, b) => tierRank(a) - tierRank(b));

  // Same bracket-tree centering BracketView.tsx itself uses for a real
  // tree stage (a power-of-2 size) — match i of stage r sits at the exact
  // vertical midpoint of matches 2i/2i+1 of stage r-1, so the default
  // layout actually LOOKS like a bracket (each round converging toward
  // the next) instead of every column just stacking top-to-bottom. Scaled
  // from BracketView's own fixed row unit to this view's taller node
  // height — the ALGORITHM is identical, only the pixel scale differs.
  // A standalone, non-power-of-2 stage (e.g. "13th-15th Placing") isn't
  // part of that tree at all — same as BracketView's own stages/
  // standaloneStages split, it just stacks sequentially in its own
  // trailing column(s) after every real tree stage.
  const unitSrc = BRACKET_MATCH_H + BRACKET_BASE_GAP;
  const unitDst = MATCH_NODE_H + ROW_GAP;
  const rowScale = unitDst / unitSrc;

  let laneY = 0;
  for (const tier of tiers) {
    const stageList = buckets.get(tier)!;
    const maxRows = Math.max(1, ...stageList.map(([, ms]) => ms.length));
    // Numeric order within a stage ("Quarterfinal 1" before "Quarterfinal
    // 2"...) is what makes the centering math pair the CORRECT two matches
    // into their feeding match one column over — bucketByTierThenStage
    // doesn't guarantee this order on its own (it just groups whatever
    // order `matches` arrived in).
    const sortedStageList = stageList.map(([name, ms]) =>
      [name, [...ms].sort((a, b) => bareStageLabel(a).localeCompare(bareStageLabel(b), undefined, { numeric: true }))] as [string, ScheduledMatch[]]
    );
    const primaryStages = sortedStageList.filter(([name]) => isPow2Stage(knockoutStageSize(name)));
    const standaloneStages = sortedStageList.filter(([name]) => !isPow2Stage(knockoutStageSize(name)));
    const centers = computeBracketCenters(primaryStages.map(([, ms]) => ms.length)).map(col => col.map(y => y * rowScale));

    primaryStages.forEach(([, ms], colIdx) => {
      ms.forEach((m, rowIdx) => {
        const node = matchById.get(m.id);
        if (!node) return;
        const centerY = centers[colIdx]?.[rowIdx] ?? (rowIdx * unitDst + unitDst / 2);
        nodes.push({
          id: m.id, type: 'matchNode',
          position: { x: POOL_COL_W + 60 + colIdx * (COL_W + COL_GAP), y: laneY + centerY - MATCH_NODE_H / 2 },
          data: {}, // filled in by the caller once draft overlay/legal sources are known
        });
      });
    });
    standaloneStages.forEach(([, ms], idx) => {
      const colIdx = primaryStages.length + idx;
      ms.forEach((m, rowIdx) => {
        const node = matchById.get(m.id);
        if (!node) return;
        nodes.push({
          id: m.id, type: 'matchNode',
          position: { x: POOL_COL_W + 60 + colIdx * (COL_W + COL_GAP), y: laneY + rowIdx * unitDst },
          data: {},
        });
      });
    });
    laneY += maxRows * unitDst + LANE_GAP;
  }

  return nodes;
}

export function ScheduleFlowView(props: ScheduleFlowViewProps) {
  const { updateMatch } = useMatchScheduleStore();
  const [slotDrafts, setSlotDrafts] = useState<Map<string, SlotDraft>>(new Map());
  const [fieldDrafts, setFieldDrafts] = useState<Map<string, FieldDraft>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const graph = useMemo(() => buildScheduleFlowGraph({
    knockoutMatches: props.knockoutMatches,
    allCategoryMatches: props.allCategoryMatches,
    pools: props.pools,
    teams: props.teams,
    results: props.results,
    settings: props.settings,
    sport: props.sport,
    tournamentId: props.tournamentId,
    category: props.category,
  }), [props.knockoutMatches, props.allCategoryMatches, props.pools, props.teams, props.results, props.settings, props.sport, props.tournamentId, props.category]);

  const matchById = useMemo(() => new Map(props.knockoutMatches.map(m => [m.id, m])), [props.knockoutMatches]);

  const onSlotEdit = useCallback((matchId: string, side: 'A' | 'B', kind: 'rewire' | 'rename', text: string) => {
    setSlotDrafts(prev => { const next = new Map(prev); next.set(`${matchId}:${side}`, { kind, text }); return next; });
  }, []);
  const onClearSlotDraft = useCallback((matchId: string, side: 'A' | 'B') => {
    setSlotDrafts(prev => { const next = new Map(prev); next.delete(`${matchId}:${side}`); return next; });
  }, []);
  const onEditField = useCallback((matchId: string, patch: FieldDraft) => {
    setFieldDrafts(prev => { const next = new Map(prev); next.set(matchId, { ...next.get(matchId), ...patch }); return next; });
  }, []);
  const onToggleExpand = useCallback((nodeId: string) => {
    setExpanded(prev => { const next = new Set(prev); if (next.has(nodeId)) next.delete(nodeId); else next.add(nodeId); return next; });
  }, []);

  const poolByName = useMemo(() => new Map(graph.pools.map(p => [normPoolName(p.name), p])), [graph.pools]);

  const { nodes: computedNodes, edges } = useMemo(() => {
    const laidNodes = layoutGraph(graph);
    // Edges keyed by `${targetMatchId}:${targetSide}` — a slot has at most
    // one incoming edge, so this is also how a pending draft REWIRE
    // replaces the base graph's own edge for that one slot below. A
    // pending RENAME never touches the edge — it only changes the
    // displayed name, not what actually feeds the slot.
    const edgeBySlot = new Map(graph.edges.map(e => [`${e.targetMatchId}:${e.targetSide}`, e]));
    let draftEdgeSeq = 0;

    const withData: Node[] = laidNodes.map(n => {
      if (n.type === 'poolNode') {
        const pool = graph.pools.find(p => p.id === n.id)!;
        const data: PoolNodeData = {
          pool, expanded: expanded.has(n.id), onToggleExpand: () => onToggleExpand(n.id),
          slotDrafts, fieldDrafts, onSlotEdit, onClearSlotDraft, onEditField,
        };
        return { ...n, data };
      }
      const node = graph.matches.find(fm => fm.id === n.id)!;
      const draftA = slotDrafts.get(`${node.id}:A`);
      const draftB = slotDrafts.get(`${node.id}:B`);
      const applyDraft = (base: FlowRef, draft: SlotDraft | undefined): FlowRef => {
        if (!draft) return base;
        if (draft.kind === 'rename') return { ...base, text: draft.text, team: base.team ? { ...base.team, name: draft.text } : undefined };
        return parseSlotRef(draft.text, undefined, undefined, PLACEHOLDER_COLOR, undefined);
      };
      const effA = applyDraft(node.slotA, draftA);
      const effB = applyDraft(node.slotB, draftB);
      // Only a REWIRE changes what feeds the slot — see edgeBySlot's own
      // comment above.
      if (draftA?.kind === 'rewire') {
        const e = deriveEdgeForRef(effA, node.id, 'A', node.tier, poolByName, props.knockoutMatches, () => `draft-a-${draftEdgeSeq++}`);
        if (e) edgeBySlot.set(`${node.id}:A`, e); else edgeBySlot.delete(`${node.id}:A`);
      }
      if (draftB?.kind === 'rewire') {
        const e = deriveEdgeForRef(effB, node.id, 'B', node.tier, poolByName, props.knockoutMatches, () => `draft-b-${draftEdgeSeq++}`);
        if (e) edgeBySlot.set(`${node.id}:B`, e); else edgeBySlot.delete(`${node.id}:B`);
      }
      const match = matchById.get(node.id)!;
      const legalA = node.slotAEditable ? legalSourcesFor(match, 'A', { knockoutMatches: props.knockoutMatches, rankCandidates: props.rankCandidates }) : [];
      const legalB = node.slotBEditable ? legalSourcesFor(match, 'B', { knockoutMatches: props.knockoutMatches, rankCandidates: props.rankCandidates }) : [];
      const data: MatchNodeData = {
        node, matchNumber: props.matchNumbers.get(node.id), effA, effB, draftA, draftB, legalA, legalB,
        fieldDraft: fieldDrafts.get(node.id), expanded: expanded.has(node.id), onToggleExpand: () => onToggleExpand(node.id),
        onSlotEdit, onClearSlotDraft, onEditField,
      };
      return { ...n, data };
    });

    const rfEdges: Edge[] = Array.from(edgeBySlot.entries()).map(([key, e]) => {
      const pending = slotDrafts.get(key)?.kind === 'rewire';
      return {
        id: e.id,
        source: e.sourceNodeId,
        sourceHandle: e.sourceHandle,
        target: e.targetMatchId,
        targetHandle: `slot${e.targetSide}`,
        animated: pending || !e.resolved,
        style: pending
          ? { stroke: '#f59e0b', strokeDasharray: '3 3' }
          : { stroke: e.resolved ? '#4ade80' : PLACEHOLDER_COLOR, strokeDasharray: e.resolved ? undefined : '4 3' },
      };
    });
    return { nodes: withData, edges: rfEdges };
  }, [graph, slotDrafts, fieldDrafts, expanded, matchById, poolByName, props.knockoutMatches, props.rankCandidates, props.matchNumbers, onSlotEdit, onClearSlotDraft, onEditField, onToggleExpand]);

  // React Flow owns node POSITION as its own state (so dragging works) —
  // this view only ever supplies fresh DATA/layout defaults; a merge below
  // keeps whatever position the operator already dragged a node to instead
  // of snapping it back on every data recompute (a new draft, an expand/
  // collapse, a pool finishing...). Position is deliberately session-local,
  // not written back anywhere — it's a presentation convenience, not
  // schedule data.
  const [rfNodes, setRfNodes, onNodesChange] = useNodesState<Node>([]);
  useEffect(() => {
    setRfNodes(prev => {
      const prevById = new Map(prev.map(n => [n.id, n]));
      // Preserve BOTH position (drag survives any data recompute) AND
      // `measured` (React Flow's own tracked on-screen width/height for
      // this node, used to compute exactly where each handle sits for
      // edge endpoints) — spreading only `position` dropped `measured` on
      // every recompute (any draft edit, expand/collapse toggle...),
      // forcing a remeasure cycle each time and visibly desyncing edges
      // from their handles mid-transition.
      return computedNodes.map(n => {
        const old = prevById.get(n.id);
        return old ? { ...n, position: old.position, measured: old.measured } : n;
      });
    });
  }, [computedNodes, setRfNodes]);

  const unsavedCount = slotDrafts.size + fieldDrafts.size;
  const save = () => {
    slotDrafts.forEach((edit, key) => {
      const [matchId, side] = key.split(':') as [string, 'A' | 'B'];
      updateMatch(matchId, edit.kind === 'rewire'
        ? placeholderPatch(side, edit.text)
        : (side === 'A' ? { teamAName: edit.text } : { teamBName: edit.text }));
    });
    fieldDrafts.forEach((patch, matchId) => updateMatch(matchId, patch));
    setSlotDrafts(new Map());
    setFieldDrafts(new Map());
  };
  const discard = () => { setSlotDrafts(new Map()); setFieldDrafts(new Map()); };

  return (
    <div className="tm-flow-view">
      <div className="tm-flow-toolbar">
        {unsavedCount > 0 ? (
          <>
            <span className="tm-flow-toolbar-count"><AlertTriangle size={13} strokeWidth={2} /> {unsavedCount} unsaved change{unsavedCount === 1 ? '' : 's'}</span>
            <button type="button" className="tm-io-btn tm-io-btn--ok" onClick={save}><Check size={13} strokeWidth={2} /> Save</button>
            <button type="button" className="tm-io-btn" onClick={discard}><RotateCcw size={13} strokeWidth={2} /> Discard</button>
          </>
        ) : (
          <span className="tm-flow-toolbar-hint">Click a box to expand it, ✏️ a slot to rewire or rename it, or drag a box to rearrange — nothing changes until you press Save.</span>
        )}
      </div>
      <div className="tm-flow-canvas">
        <ReactFlowProvider>
          <ReactFlow
            nodes={rfNodes}
            edges={edges}
            onNodesChange={onNodesChange}
            nodeTypes={nodeTypes}
            // 'smoothstep' always terminates EXACTLY at both handles'
            // measured centers (right-angled segments, no curve-fitting) —
            // the default 'bezier' type can visually overshoot/undershoot
            // a handle when two nodes sit close together, which is what
            // looked like a disconnected line.
            defaultEdgeOptions={{ type: 'smoothstep' }}
            fitView
            minZoom={0.15}
            maxZoom={1.5}
            nodesConnectable={false}
            edgesFocusable={false}
          >
            <Background />
            <Controls showInteractive={false} />
          </ReactFlow>
        </ReactFlowProvider>
      </div>
    </div>
  );
}
