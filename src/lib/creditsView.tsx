// Shared presentational content for kind:'credits' — see TemplateElement's
// own doc comment on the kind (types/canvas.ts) for the full field list.
// A genuine shared component (not duplicated per-renderer like most other
// kinds' JSX in this app) since the actual visual content here is identical
// between CgTemplateWidget.tsx's real output and CgTemplateDesigner.tsx's
// preview — only the OUTER animation wiring differs (see
// lib/useCreditsAnimation.ts), which stays entirely in each renderer's own
// file via the `innerRef` callback below.
import { useLayoutEffect, useRef, type CSSProperties } from 'react';
import { gsap } from 'gsap';
import { Star } from 'lucide-react';
import type { CreditsQuote, CreditsSection } from '../types/canvas';
import { fontFamilyCss } from './cgFonts';
import { resolveImageUrl } from './imageUrl';

export interface CreditsStyle {
  fontFamily?: string;
  align: 'left' | 'center' | 'right';
  titleFontSize: number;
  titleColor: string;
  titleBold: boolean;
  roleFontSize: number;
  roleColor: string;
  nameFontSize: number;
  nameColor: string;
  nameBold: boolean;
  entryGap: number;
  sectionGap: number;
  /** An entry's own `logoUrl` (see CreditsEntry's own doc comment) renders
   *  at this height, px — width follows the image's own aspect ratio. */
  logoHeight: number;
  /** A section's own optional `quote` (see CreditsQuote's own doc comment)
   *  — quote text, star rating, and attribution line styling. */
  quoteFontSize: number;
  quoteColor: string;
  starColor: string;
  starSize: number;
  attributionFontSize: number;
  attributionColor: string;
}

export function creditsStyleFromConfig(config: Record<string, any>): CreditsStyle {
  return {
    fontFamily: config.fontFamily,
    align: config.align ?? 'center',
    titleFontSize: config.titleFontSize ?? 22,
    titleColor: config.titleColor ?? '#ffffff',
    titleBold: config.titleBold ?? true,
    roleFontSize: config.roleFontSize ?? 15,
    roleColor: config.roleColor ?? '#aaaaaa',
    nameFontSize: config.nameFontSize ?? 18,
    nameColor: config.nameColor ?? '#ffffff',
    nameBold: config.nameBold ?? false,
    entryGap: config.entryGap ?? 6,
    sectionGap: config.sectionGap ?? 36,
    logoHeight: config.logoHeight ?? 60,
    quoteFontSize: config.quoteFontSize ?? 16,
    quoteColor: config.quoteColor ?? '#ffffff',
    starColor: config.starColor ?? '#ffd700',
    starSize: config.starSize ?? 16,
    attributionFontSize: config.attributionFontSize ?? 13,
    attributionColor: config.attributionColor ?? '#aaaaaa',
  };
}

/** style.align → a flex `justify-content`/`align-items` keyword — shared by
 *  the title row and the quote block's star row below (both need a flex
 *  row justified the same way the rest of this element's text aligns). */
function alignToFlex(align: CreditsStyle['align']): 'flex-start' | 'center' | 'flex-end' {
  return align === 'left' ? 'flex-start' : align === 'right' ? 'flex-end' : 'center';
}

/** Splits `entries` into `columnCount` COLUMN-major chunks — the first
 *  Math.ceil(n/columnCount) entries fill column 0 top-to-bottom, the next
 *  chunk fills column 1, etc. (as opposed to the row-major wrap the 'grid'
 *  layout's CSS grid already does). The last column(s) may hold one fewer
 *  entry than earlier ones when entries.length doesn't divide evenly. */
function chunkColumnMajor<T>(entries: T[], columnCount: number): T[][] {
  const cols = Math.max(1, columnCount);
  const perColumn = Math.ceil(entries.length / cols) || 1;
  const result: T[][] = [];
  for (let c = 0; c < cols; c++) {
    result.push(entries.slice(c * perColumn, (c + 1) * perColumn));
  }
  return result;
}

/** 4 small L-shaped corner marks, absolutely positioned inside a
 *  `position:relative` parent — the 'brackets' cardStyle's HUD-frame
 *  accent, an alternative to a plain full-rectangle border. Each corner is
 *  plain CSS borders (2 of 4 sides set) rather than SVG — the app's generic
 *  per-element border/glow system (lib/cgEffects.ts) only draws a full
 *  closed ring via SVG, so this stays a tiny bespoke CSS renderer rather
 *  than extending that. Purely decorative (`pointerEvents: 'none'`) and
 *  never contributes to the card's own height — the card around it always
 *  has non-zero in-flow content of its own (cardPadding + the entry's
 *  required `name` field), so it can't collapse to zero height around
 *  these absolutely-positioned siblings. */
function CardCornerBrackets({ size, color }: { size: number; color: string }) {
  const t = 2;
  const corners = [
    { top: 0, left: 0, borderTop: `${t}px solid ${color}`, borderLeft: `${t}px solid ${color}` },
    { top: 0, right: 0, borderTop: `${t}px solid ${color}`, borderRight: `${t}px solid ${color}` },
    { bottom: 0, left: 0, borderBottom: `${t}px solid ${color}`, borderLeft: `${t}px solid ${color}` },
    { bottom: 0, right: 0, borderBottom: `${t}px solid ${color}`, borderRight: `${t}px solid ${color}` },
  ] as const;
  return (
    <>
      {corners.map((c, i) => (
        <span key={i} style={{ position: 'absolute', width: size, height: size, pointerEvents: 'none', ...c }} />
      ))}
    </>
  );
}

/** A 0-5 star rating row — `Math.round(rating)` stars filled solid, the
 *  remainder outline-only, via lucide-react's own `Star` glyph (inline SVG,
 *  not a Unicode ★/☆ glyph, for crisp broadcast-quality rendering) — this
 *  app already renders lucide icons directly inside real broadcast output
 *  elsewhere (CgTemplateWidget.tsx's loading/placeholder icons), so no
 *  bespoke SVG path is needed here either. `registerStarRef` hands back
 *  each star's own DOM node (keyed by index) so CreditsQuoteBlock's entrance
 *  animation can pop them in one at a time instead of all at once. */
function StarRating({ rating, size, color, registerStarRef }: { rating: number; size: number; color: string; registerStarRef?: (i: number, node: SVGSVGElement | null) => void }) {
  const filled = Math.max(0, Math.min(5, Math.round(rating)));
  return (
    <div style={{ display: 'flex', gap: 2 }}>
      {Array.from({ length: 5 }, (_, i) => (
        <Star key={i} ref={(node) => registerStarRef?.(i, node)} size={size} color={color} fill={i < filled ? color : 'none'} strokeWidth={1.5} />
      ))}
    </div>
  );
}

/** One laurel leaf's own local position/rotation/scale, placed along a
 *  branch that curves up and away from a shared base point (where both
 *  branches of a wreath meet, e.g. right behind a star rating) — see
 *  LaurelBranch's own doc comment for how this is used. */
interface LaurelLeaf { x: number; y: number; angle: number; scale: number }

/** Leaves for ONE branch (canonical "curves up and to the left" shape —
 *  LaurelBranch mirrors this for the right-hand branch rather than this
 *  function computing both directions itself). Modeled as points along a
 *  circle of the given `radius` centered `radius`px to the left of the
 *  branch's own base (0,0) — angle 0 sits exactly at the base (where the
 *  circle's rightmost point coincides with the origin), increasing angle
 *  sweeps up and over to the left, dipping back down slightly past ~90°
 *  for the classic wreath "curls back in at the tip" look. Each leaf's own
 *  rotation follows the tangent of that sweep (angle+90°) so it always
 *  points "outward" along the branch's own direction of travel, same as a
 *  real laurel leaf would. */
function laurelBranchLeaves(count: number, radius: number, sweepDeg: number): LaurelLeaf[] {
  const leaves: LaurelLeaf[] = [];
  for (let i = 0; i < count; i++) {
    const t = count <= 1 ? 0 : i / (count - 1);
    const angleDeg = t * sweepDeg;
    const angleRad = (angleDeg * Math.PI) / 180;
    const x = -radius + radius * Math.cos(angleRad);
    const y = -radius * Math.sin(angleRad);
    leaves.push({ x, y, angle: angleDeg + 90, scale: 1 - t * 0.35 });
  }
  return leaves;
}

/** A single laurel leaf's own silhouette — a plain pointed almond shape,
 *  10px tall by 6px wide before each leaf's own `scale`/position transform
 *  — simple and small enough to read clearly at the tiny sizes a wreath
 *  flanking a star rating actually renders at, rather than a more detailed
 *  (and here illegible) leaf-vein illustration. */
const LAUREL_LEAF_PATH = 'M0,-5 Q3,0 0,5 Q-3,0 0,-5 Z';

/** One side of a laurel wreath — the classic film-festival "Official
 *  Selection" laurel, flanking CreditsQuoteBlock's own star rating.
 *  `mirror` renders the SAME leaf geometry (always computed as the
 *  canonical left-curving branch by laurelBranchLeaves above) flipped via
 *  a single `<g transform="scale(-1,1)">` for the right-hand side — an SVG
 *  group transform correctly mirrors each leaf's own individual rotation
 *  too, so there's no separate "mirrored angle" math needed. `registerLeafRef`
 *  hands back each leaf's own DOM node (keyed by index) for the entrance
 *  animation below to stagger in from base to tip. */
function LaurelBranch({ size, color, mirror, registerLeafRef }: { size: number; color: string; mirror?: boolean; registerLeafRef?: (i: number, node: SVGPathElement | null) => void }) {
  const leaves = laurelBranchLeaves(7, size * 0.9, 150);
  return (
    <svg width={size * 1.7} height={size * 1.4} viewBox="-35 -22 40 30" style={{ overflow: 'visible', flexShrink: 0 }}>
      <g transform={mirror ? 'scale(-1,1)' : undefined}>
        {leaves.map((leaf, i) => (
          <path
            key={i}
            ref={(node) => registerLeafRef?.(i, node)}
            d={LAUREL_LEAF_PATH}
            fill={color}
            transform={`translate(${leaf.x},${leaf.y}) rotate(${leaf.angle}) scale(${leaf.scale})`}
          />
        ))}
      </g>
    </svg>
  );
}

/** CreditsSection's own optional `quote` — a laurel wreath flanking a star
 *  rating (only if `quote.rating` is truthy), an italic quote line, and an
 *  optional attribution line. Rendered by CreditsSectionContent BEFORE a
 *  section's entries (or standalone if the section has zero entries — this
 *  component doesn't look at entries at all).
 *
 *  Plays a one-time entrance animation on mount — leaves pop in one at a
 *  time from the base of each branch out to the tip, then the stars pop in
 *  left-to-right, then the quote text fades/slides up, then the
 *  attribution fades in — the same staggered "elements build on top of
 *  each other" feel common to Lottie-style micro-animations (a laurel/
 *  award reveal, a rating counting up), rather than everything simply
 *  appearing at once. GSAP (this app's own animation library everywhere
 *  else) drives it directly via refs, same technique as every other
 *  self-contained per-kind animation in this app (ticker's scroll,
 *  imagePlaylist's slideshow) — plays once per mount, same as those. */
function CreditsQuoteBlock({ quote, style }: { quote: CreditsQuote; style: CreditsStyle }) {
  const leftLeafRefs = useRef<(SVGPathElement | null)[]>([]);
  const rightLeafRefs = useRef<(SVGPathElement | null)[]>([]);
  const starRefs = useRef<(SVGSVGElement | null)[]>([]);
  const quoteRef = useRef<HTMLDivElement | null>(null);
  const attributionRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const leaves = [...leftLeafRefs.current, ...rightLeafRefs.current].filter(Boolean);
    const stars = starRefs.current.filter(Boolean);
    const tl = gsap.timeline();
    if (leaves.length) {
      gsap.set(leaves, { transformOrigin: '0% 100%' });
      tl.from(leaves, { opacity: 0, scale: 0, duration: 0.35, stagger: 0.035, ease: 'back.out(2)' });
    }
    if (stars.length) {
      tl.from(stars, { opacity: 0, scale: 0, duration: 0.3, stagger: 0.08, ease: 'back.out(3)' }, leaves.length ? '-=0.25' : 0);
    }
    if (quoteRef.current) {
      tl.from(quoteRef.current, { opacity: 0, y: 10, duration: 0.4 }, '-=0.1');
    }
    if (attributionRef.current) {
      tl.from(attributionRef.current, { opacity: 0, duration: 0.3 });
    }
    return () => { tl.kill(); };
    // Intentionally run once per mount only — see this component's own doc
    // comment for why (mirrors every other self-contained credits/kind
    // animation in this app, which also plays once per instance).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'inherit', marginBottom: style.entryGap * 2 }}>
      {!!quote.rating && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: alignToFlex(style.align), marginBottom: 6 }}>
          <LaurelBranch size={style.starSize} color={style.starColor} registerLeafRef={(i, node) => { leftLeafRefs.current[i] = node; }} />
          <StarRating rating={quote.rating} size={style.starSize} color={style.starColor} registerStarRef={(i, node) => { starRefs.current[i] = node; }} />
          <LaurelBranch size={style.starSize} color={style.starColor} mirror registerLeafRef={(i, node) => { rightLeafRefs.current[i] = node; }} />
        </div>
      )}
      <div ref={quoteRef} style={{ fontSize: style.quoteFontSize, color: style.quoteColor, fontStyle: 'italic' }}>&ldquo;{quote.text}&rdquo;</div>
      {quote.attribution && (
        <div ref={attributionRef} style={{ fontSize: style.attributionFontSize, color: style.attributionColor, marginTop: 4 }}>{quote.attribution}</div>
      )}
    </div>
  );
}

/** One entry's own content (logo+caption, or role+name) — shared by every
 *  layout below, which only differ in how they WRAP this, never in what it
 *  says. `nowrap` is true for 'list'/'logoRow' (every line stays single-
 *  line) and false for 'grid'/'columns' (a card/column is a fixed width, so
 *  a long name needs to be allowed to wrap onto a second line instead of
 *  overflowing). `logoMaxWidth`/`logoMaxHeight` (from the section's own
 *  fields, see CreditsSection's own doc comment) override `style.logoHeight`
 *  with true max-bound scaling instead of a fixed height when either is
 *  set. */
function CreditsEntryContent({ entry, style, nowrap, logoMaxWidth, logoMaxHeight }: { entry: CreditsSection['entries'][number]; style: CreditsStyle; nowrap: boolean; logoMaxWidth?: number; logoMaxHeight?: number }) {
  const whiteSpace = nowrap ? 'nowrap' : undefined;
  const logoStyle = (logoMaxWidth || logoMaxHeight)
    ? { maxWidth: logoMaxWidth ?? style.logoHeight * 4, maxHeight: logoMaxHeight ?? style.logoHeight, width: 'auto' as const, height: 'auto' as const, objectFit: 'contain' as const }
    : { height: style.logoHeight, maxWidth: style.logoHeight * 4, objectFit: 'contain' as const };
  return entry.logoUrl ? (
    <>
      <img src={resolveImageUrl(entry.logoUrl)} alt={entry.name || ''} style={logoStyle} />
      {entry.name && (
        <div style={{ fontSize: style.nameFontSize * 0.7, color: style.nameColor, marginTop: 2, whiteSpace }}>{entry.name}</div>
      )}
    </>
  ) : (
    <>
      {entry.role && (
        <div style={{ fontSize: style.roleFontSize, color: style.roleColor, whiteSpace }}>{entry.role}</div>
      )}
      <div style={{ fontSize: style.nameFontSize, color: style.nameColor, fontWeight: style.nameBold ? 700 : 400, whiteSpace }}>{entry.name}</div>
    </>
  );
}

/** One entry's own wrapper styling (background/border/padding/radius/
 *  margin) — shared by EVERY layout now, not just grid. `isGridDefault`
 *  only affects what happens when `section.cardBg`/`cardBorderColor`/
 *  `cardPadding`/`cardRadius` are left UNSET: grid keeps falling back to
 *  its original plain-card look (so an existing grid section's look never
 *  changes), every other layout falls back to fully invisible chrome (so
 *  an existing list/columns/logoRow section's look ALSO never changes) —
 *  in both cases, setting any of these fields explicitly always applies,
 *  on any layout. */
function entryWrapperStyle(section: CreditsSection, isGridDefault: boolean): CSSProperties {
  const brackets = isGridDefault && section.cardStyle === 'brackets';
  const borderWidth = section.cardBorderWidth ?? (brackets ? 2 : 1);
  return {
    position: 'relative',
    padding: section.cardPadding ?? (isGridDefault ? 12 : undefined),
    margin: section.margin,
    background: section.cardBg ?? (isGridDefault && !brackets ? 'rgba(255,255,255,0.06)' : undefined),
    border: brackets ? 'none' : (section.cardBorderColor ? `${borderWidth}px solid ${section.cardBorderColor}` : (isGridDefault ? `${borderWidth}px solid rgba(255,255,255,0.14)` : undefined)),
    borderRadius: section.cardRadius ?? (isGridDefault ? 8 : undefined),
  };
}

/** One section's own title + optional quote + entries. An entry with its
 *  own `logoUrl` set renders that image (at `style.logoHeight`, or the
 *  section's own `logoMaxWidth`/`logoMaxHeight` override, aspect-preserved)
 *  instead of role/name text — `name`, if ALSO set, becomes a small caption
 *  under the logo (a sponsor's own name under its mark), `role` is ignored
 *  for a logo entry (there's no sensible place for it next to an image). An
 *  entry with no logo and no `role` renders just its (bold-by-config) name,
 *  centered/aligned the same as every other line; one WITH a role renders
 *  "Role, Name" stacked as two lines (role small/muted above, name below)
 *  so a department credit reads clearly without a two-column layout.
 *
 *  `section.layout` (see CreditsSection's own doc comment) picks how
 *  entries are wrapped:
 *   - 'grid' — a responsive grid of cards (bordered, or `cardStyle:
 *     'brackets'` for 4 corner-accent marks instead), row-major.
 *   - 'columns' — plain role/name text chunked COLUMN-major into
 *     `section.columns` stacked columns — a "Directed By / Edited By |
 *     Written By / Produced By" look.
 *   - 'logoRow' — a single tight wrapping row, meant for logo-only entries
 *     (a festival-laurel badge strip).
 *   - unset/'list' — the original single stacked column.
 *  Every layout now shares the SAME gap/padding/margin/background/border
 *  fields (see entryWrapperStyle above and CreditsSection's own doc
 *  comments) — only grid/columns/logoRow's own structural wrapping (a CSS
 *  grid, column-major chunks, or a wrapping row) actually differs. */
export function CreditsSectionContent({ section, style }: { section: CreditsSection; style: CreditsStyle }) {
  const isGrid = section.layout === 'grid';
  const isColumns = section.layout === 'columns';
  const isLogoRow = section.layout === 'logoRow';
  const titleAlign = alignToFlex(style.align);
  const logoProps = { logoMaxWidth: section.logoMaxWidth, logoMaxHeight: section.logoMaxHeight };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: titleAlign, textAlign: style.align, fontFamily: fontFamilyCss(style.fontFamily) }}>
      {section.title && (
        <div style={{ fontSize: style.titleFontSize, color: style.titleColor, fontWeight: style.titleBold ? 700 : 400, letterSpacing: 1, marginBottom: style.entryGap * 2, whiteSpace: 'nowrap' }}>
          {section.title}
        </div>
      )}
      {section.quote && <CreditsQuoteBlock quote={section.quote} style={style} />}
      {isGrid ? (
        <div style={{
          display: 'grid',
          gridTemplateColumns: `repeat(${Math.max(1, section.columns ?? 3)}, auto)`,
          rowGap: section.rowGap ?? style.entryGap,
          columnGap: section.columnGap ?? section.rowGap ?? style.entryGap,
        }}>
          {section.entries.map((entry) => {
            const brackets = section.cardStyle === 'brackets';
            return (
              <div key={entry.id} style={{ ...entryWrapperStyle(section, true), display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center' }}>
                <CreditsEntryContent entry={entry} style={style} nowrap={false} {...logoProps} />
                {brackets && <CardCornerBrackets size={section.cardBracketSize ?? 14} color={section.cardBorderColor ?? 'rgba(255,255,255,0.4)'} />}
              </div>
            );
          })}
        </div>
      ) : isColumns ? (
        <div style={{ display: 'flex', flexDirection: 'row', columnGap: section.columnGap ?? section.rowGap ?? style.entryGap * 4 }}>
          {chunkColumnMajor(section.entries, section.columns ?? 2).map((col, ci) => (
            <div key={ci} style={{ display: 'flex', flexDirection: 'column', alignItems: 'inherit', rowGap: section.rowGap ?? style.entryGap }}>
              {col.map((entry) => (
                <div key={entry.id} style={{ ...entryWrapperStyle(section, false), display: 'flex', flexDirection: 'column', alignItems: 'inherit' }}>
                  <CreditsEntryContent entry={entry} style={style} nowrap={false} {...logoProps} />
                </div>
              ))}
            </div>
          ))}
        </div>
      ) : isLogoRow ? (
        <div style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: titleAlign, rowGap: section.rowGap ?? section.columnGap ?? 8, columnGap: section.columnGap ?? 8 }}>
          {section.entries.map((entry) => (
            <div key={entry.id} style={{ ...entryWrapperStyle(section, false), display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
              <CreditsEntryContent entry={entry} style={style} nowrap {...logoProps} />
            </div>
          ))}
        </div>
      ) : (
        section.entries.map((entry) => (
          <div key={entry.id} style={{ ...entryWrapperStyle(section, false), marginBottom: (section.rowGap ?? style.entryGap) + (section.margin ?? 0), display: 'flex', flexDirection: 'column', alignItems: 'inherit' }}>
            <CreditsEntryContent entry={entry} style={style} nowrap {...logoProps} />
          </div>
        ))
      )}
    </div>
  );
}
