import { useEffect, useRef, useState } from 'react';
import { Play, Square } from 'lucide-react';
import { useAppSettings } from '../stores/appSettingsStore';
import { useCanvasStore } from '../stores/canvasStore';
import { useCgPlayoutStore, LIBRARY_PREVIEW_LAYER, type CgLayer } from '../stores/cgPlayoutStore';
import { hasAnimationStates } from './CgChannelOutputPage';
import { WidgetRenderer } from './widgets/index';
import type { CanvasWidget } from '../types/canvas';

// The bar's original, fixed box size — now just the DEFAULT height (see
// appSettingsStore's cgMonitorBoxHeight) and the aspect ratio every other
// height derives its width from, via the resize handle below.
const DEFAULT_BOX_H = 124;
const BOX_ASPECT = 220 / DEFAULT_BOX_H;
const MAX_BOX_H_CEILING = 400;

// A broadcast-style Preview/Program monitor bank for one CG Playout
// channel — PROGRAM shows what's actually on air (status playing/stopping),
// PREVIEW shows what's cued and ready (status loaded, including
// CgTemplateLibraryGrid.tsx's own reserved LIBRARY_PREVIEW_LAYER), same
// PRV/PGM mental model this app already uses for vMix inputs, just for the
// CG side. PREVIEW renders on the left, PROGRAM on the right — same
// left-to-right "cue, then it becomes this" reading order a vision mixer's
// own Preview/Program pair conventionally uses. Two stacked bars at the top
// of the main content area (was a vertical right-hand sidebar before): a
// slim title bar (name/channel/collapse), then a dedicated bar holding just
// the boxes so resizing them doesn't jostle those controls around.
// Reads canvasStore/cgPlayoutStore directly rather than going through the
// `?cgChannel=` sync route — this main window already IS the sync host, so
// it already has the real state in the same process, no round-trip needed.
// PROGRAM mirrors the real output's In/Loop/Out animation (same
// hasAnimationStates/playPhase logic as CgChannelOutputPage.tsx) since it's
// meant to show what's actually on air — its own play phase/signals come
// straight from each layer's live `status` there's no other way to read.
// Also applies the SAME `preloading` gate CgChannelOutputPage.tsx's own
// PROGRAM rendering uses (see programLayers below) — status can flip to
// 'playing' before this process's own copy of the asset has finished
// warming, and showing it here a beat early is exactly the kind of
// Monitor/output mismatch this bar exists to prevent.
// PREVIEW instead has its own small local Play/Stop toggle (previewPhase
// below) — deliberately never WRITING to cgPlayoutStore/any layer's real
// `status`, so "just let me see the animation" can NEVER promote anything
// to Program or otherwise affect what's actually on air. It still READS
// real layer state though (see livePreviewLayer below): if the cued
// template is already live on some real layer somewhere, PREVIEW joins
// that in sync instead of ever running its own independent/restarted copy.
export function CgMonitorBar() {
  const { cgMonitorCollapsed, setCgMonitorCollapsed, cgMonitorChannel, setCgMonitorChannel, cgMonitorBoxHeight, setCgMonitorBoxHeight } = useAppSettings();
  const { pages, libraryPages } = useCanvasStore();
  const layers = useCgPlayoutStore((s) => s.layers);

  // PREVIEW's own local "play the animation" toggle — see the doc comment
  // above for why this is plain component state instead of routing through
  // playLayer()/stopLayer(). Reset back to "at rest" whenever a DIFFERENT
  // widget gets cued into the library-preview slot (comparing widgetId, not
  // just "any change" — reselecting the SAME template shouldn't reset an
  // animation already mid-flight) so switching templates in the library
  // never leaves the new one stuck showing a stale mid/end-of-animation
  // frame left over from whatever was cued there before.
  const [previewPhase, setPreviewPhase] = useState<'in' | 'out' | undefined>(undefined);
  const [previewPlaySignal, setPreviewPlaySignal] = useState(0);
  const libraryPreviewWidgetId = layers[`${cgMonitorChannel}-${LIBRARY_PREVIEW_LAYER}`]?.widgetId ?? null;
  const prevLibraryPreviewWidgetIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (libraryPreviewWidgetId !== prevLibraryPreviewWidgetIdRef.current) {
      prevLibraryPreviewWidgetIdRef.current = libraryPreviewWidgetId;
      setPreviewPhase(undefined);
    }
  }, [libraryPreviewWidgetId]);

  // The cued-for-preview template may ALSO already be live on some real
  // layer right now (any channel — an operator previewing a template while
  // it's already on air elsewhere) — when it is, PREVIEW should just show
  // THAT, in sync, rather than its own independent local Play/Stop
  // (previewPhase above), which would otherwise always restart "in" from
  // frame 0 regardless of where the live one actually is. Local Play/Stop
  // stays exactly as before for the normal case: previewing something
  // that ISN'T live anywhere yet.
  const livePreviewLayer = libraryPreviewWidgetId
    ? Object.values(layers).find((l) => l.widgetId === libraryPreviewWidgetId && l.status === 'playing' && !l.preloading)
    : undefined;

  // The largest the boxes can grow before PROGRAM and PREVIEW would touch
  // both sides of the bar — measured from the bar's own actual rendered
  // width, so it stays correct as the window/sidebar resize. Padding/gap
  // are known constants matching .cgmon-topbar's own CSS (padding: 8px
  // 14px, gap: 18px) rather than read via getComputedStyle at runtime —
  // a WebKit quirk in resolving a flex container's column-gap as a plain
  // string (rather than reliably returning "18px") would silently turn
  // this into NaN, and NaN then poisons every value downstream (Math.min/
  // max/round all propagate it) — collapsing both boxes to an invalid
  // "NaNpx" size, which the browser just drops, leaving them sized by
  // nothing but their own position:absolute children (which contribute no
  // natural size) — i.e. invisible. Plain arithmetic on fixed numbers can't
  // fail that way.
  const BAR_PADDING_X = 14;
  const BOX_GAP = 18;
  const barRef = useRef<HTMLDivElement>(null);
  const [maxBoxH, setMaxBoxH] = useState(MAX_BOX_H_CEILING);
  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const recompute = () => {
      const available = el.clientWidth - BAR_PADDING_X * 2 - BOX_GAP;
      setMaxBoxH(Math.max(60, Math.min(MAX_BOX_H_CEILING, Math.floor(available / (2 * BOX_ASPECT)))));
    };
    recompute();
    const ro = new ResizeObserver(recompute);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Dragging the handle along the bar's bottom edge resizes both boxes
  // together — width is derived to keep the shipped-with aspect ratio, so
  // there's one knob, not two, and the boxes always stay in proportion.
  // Capped at maxBoxH: the drag simply stops once PROGRAM/PREVIEW would
  // touch both sides of the bar, rather than overflowing it.
  const resizeRef = useRef<{ startY: number; startH: number } | null>(null);
  const onResizeDown = (e: React.PointerEvent) => {
    resizeRef.current = { startY: e.clientY, startH: cgMonitorBoxHeight };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onResizeMove = (e: React.PointerEvent) => {
    const r = resizeRef.current;
    if (!r) return;
    setCgMonitorBoxHeight(Math.min(r.startH + (e.clientY - r.startY), maxBoxH));
  };
  const onResizeUp = () => { resizeRef.current = null; };

  if (cgMonitorCollapsed) {
    return (
      <div className="cgmon-titlebar">
        <span className="cgmon-title">CG Monitor</span>
        <button className="sb-collapse-btn cgmon-collapse-btn" onClick={() => setCgMonitorCollapsed(false)} title="Expand CG monitor">▾</button>
      </div>
    );
  }

  const findWidget = (id: string) => [...pages, ...libraryPages].flatMap((p) => p.widgets).find((w) => w.id === id);
  const channelLayers = Object.values(layers).filter((l) => l.channel === cgMonitorChannel && l.widgetId);
  // Same `preloading` gate CgChannelOutputPage.tsx's own PROGRAM rendering
  // already applies (see its own doc comment there) — status can already
  // say 'playing' the instant ANY client's operator presses Play, before
  // THIS process's own copy of the asset has actually finished warming.
  // Without this, the Monitor could show a layer live a beat before the
  // real output (this device's own output route, or a remote one still
  // mid-preload) actually is — exactly the "doesn't mirror the output"
  // gap this bar exists to avoid.
  const programLayers = channelLayers.filter((l) => (l.status === 'playing' || l.status === 'stopping') && !(l.status === 'playing' && l.preloading)).sort((a, b) => a.layer - b.layer);
  const previewLayers = channelLayers.filter((l) => l.status === 'loaded').sort((a, b) => a.layer - b.layer);
  // Also clamped on render (not just at drag-time) — if the window shrinks
  // after a large size was set, the boxes shrink to fit instead of forcing
  // horizontal scroll; the stored preference itself is untouched, so they
  // grow back to it once there's room again. Number.isFinite guards against
  // an invalid (NaN/Infinity) size ever reaching the DOM — a box sized off
  // a bad number doesn't just look wrong, the browser drops "NaNpx"
  // entirely, and with no CSS width/height left to fall back on and only
  // position:absolute children (which contribute no natural size), the box
  // collapses to invisible rather than merely wrong-sized.
  const boxH = Number.isFinite(maxBoxH) ? Math.min(cgMonitorBoxHeight, maxBoxH) : DEFAULT_BOX_H;
  const boxW = Number.isFinite(boxH) ? Math.round(boxH * BOX_ASPECT) : Math.round(DEFAULT_BOX_H * BOX_ASPECT);

  return (
    <>
      <div className="cgmon-titlebar">
        <span className="cgmon-title">CG Monitor</span>
        <div className="cgmon-channel-row">
          <label>Channel <input type="number" min={1} className="cgp-num-input" value={cgMonitorChannel}
            onChange={(e) => setCgMonitorChannel(Number(e.target.value) || 1)} /></label>
        </div>
        <button className="sb-collapse-btn cgmon-collapse-btn" onClick={() => setCgMonitorCollapsed(true)} title="Collapse CG monitor">▴</button>
      </div>

      <div className="cgmon-topbar" ref={barRef}>
        <div className="cgmon-box-wrap">
          <div className="cgmon-box-label-row">
            <div className="cgmon-box-label cgmon-box-label--pvw">PREVIEW</div>
            {previewLayers.length > 0 && !livePreviewLayer && (
              <div className="cgmon-preview-btns">
                <button onClick={() => { setPreviewPhase('in'); setPreviewPlaySignal((n) => n + 1); }} title="Play the cued template's animation — local to this box, never affects Program">
                  <Play size={11} strokeWidth={2} />
                </button>
                <button onClick={() => setPreviewPhase('out')} title="Play its Out animation">
                  <Square size={11} strokeWidth={2} />
                </button>
              </div>
            )}
          </div>
          <MonitorBox layers={previewLayers} findWidget={findWidget} boxW={boxW} boxH={boxH}
            animFor={() => {
              // Already live elsewhere — join it exactly, same shape PROGRAM's
              // own animFor below builds for that layer, instead of ever
              // restarting it independently.
              if (livePreviewLayer) {
                return { playPhase: 'in', continueSignal: livePreviewLayer.continueSignal, loopSignal: livePreviewLayer.loopSignal, playSignal: livePreviewLayer.playSignal, playStartedAt: livePreviewLayer.playStartedAt, dataPatch: livePreviewLayer.dataPatch };
              }
              return previewPhase ? { playPhase: previewPhase, playSignal: previewPlaySignal } : {};
            }}
            // Forces a clean remount the INSTANT this box switches into (or
            // between) joining a live layer — this slot's own CgTemplateWidget
            // instance otherwise stays mounted indefinitely (same `${channel}-
            // ${layer}` key the whole time this reserved preview layer exists),
            // so its internal hasActivatedRef/mountedAtRef refs could still be
            // "used up" from an EARLIER, unrelated local Play press (the small
            // ▶ button above) by the time a real live session actually starts
            // — stale state from that earlier press, not this moment, was
            // what decided whether THIS join renders as a fresh start or not,
            // which is exactly the kind of "sometimes in sync, sometimes not"
            // mismatch a remount makes impossible: a brand new instance always
            // computes isLateJoin from a true clean slate.
            remountKey={(l) => `${l.widgetId}-${livePreviewLayer ? `live-${livePreviewLayer.playStartedAt}` : 'local'}`}
          />
        </div>

        <div className="cgmon-box-wrap">
          <div className="cgmon-box-label cgmon-box-label--pgm">PROGRAM</div>
          <MonitorBox layers={programLayers} findWidget={findWidget} boxW={boxW} boxH={boxH}
            animFor={(l) => ({ playPhase: l.status === 'playing' ? 'in' : 'out', continueSignal: l.continueSignal, loopSignal: l.loopSignal, playSignal: l.playSignal, playStartedAt: l.playStartedAt })}
          />
        </div>

        <div
          className="cgmon-resize-handle"
          onPointerDown={onResizeDown}
          onPointerMove={onResizeMove}
          onPointerUp={onResizeUp}
          title="Drag to resize the monitor boxes"
        />
      </div>
    </>
  );
}

function MonitorBox({ layers, findWidget, boxW, boxH, animFor, remountKey }: {
  layers: CgLayer[];
  findWidget: (id: string) => CanvasWidget | undefined;
  boxW: number; boxH: number;
  /** Appended to this layer's own key — PROGRAM leaves it unset (its
   *  `${channel}-${layer}` key already stays stable across a repeat Play
   *  press on purpose, restarting via playSignal in place rather than a
   *  full remount). PREVIEW sets it (see its own call site's doc comment)
   *  so switching which template is cued, or starting to join vs stop
   *  joining a live layer, always gets a provably clean instance instead of
   *  risking stale internal refs from whatever this box was doing before. */
  remountKey?: (l: CgLayer) => string;
  /** Returns the animation props to hand this one layer's WidgetRenderer —
   *  {} renders it at rest. PROGRAM derives playPhase from the layer's own
   *  live `status` (mirrors the real output exactly); PREVIEW's own caller
   *  instead returns ONE shared local phase/signal for every cued layer
   *  alike, regardless of `l` — see CgMonitorBar's own previewPhase doc
   *  comment for why that's local-only state, never cgPlayoutStore's. */
  /** `dataPatch` overrides which per-instance data patch to render with —
   *  PROGRAM leaves this unset (`l.dataPatch`, the layer's own, is already
   *  the live one); PREVIEW sets it to the matching live layer's own
   *  dataPatch when the cued template is ALSO playing live elsewhere, so a
   *  bound element (real team names/logos patched in for that specific
   *  play) shows the SAME content Program does instead of the template's
   *  raw, unpatched (often blank-looking) authored defaults. */
  animFor: (l: CgLayer) => { playPhase?: 'in' | 'out'; continueSignal?: number; loopSignal?: number; playSignal?: number; playStartedAt?: number; dataPatch?: Record<string, any> };
}) {
  return (
    <div className="cgmon-box" style={{ width: boxW, height: boxH }}>
      {layers.map((l) => {
        const widget = findWidget(l.widgetId!);
        if (!widget) return null;
        const { dataPatch: animDataPatch, ...animProps } = animFor(l);
        const pinned = { ...widget, x: 0, y: 0, config: { ...widget.config, ...(animDataPatch ?? l.dataPatch) } };
        const scale = Math.min(boxW / widget.w, boxH / widget.h, 1);
        const anim = hasAnimationStates(widget) ? animProps : {};
        return (
          <div key={`${l.channel}-${l.layer}${remountKey ? `-${remountKey(l)}` : ''}`} className="cgmon-box-layer" style={{ zIndex: l.layer }}>
            <div style={{ width: widget.w, height: widget.h, transform: `scale(${scale})` }}>
              <WidgetRenderer widget={pinned} outputOnly {...anim} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
