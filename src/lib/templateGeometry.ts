import type { TemplateElement } from '../types/canvas';

/** An element's EFFECTIVE on-screen box — same as its stored x/y/w/h,
 *  except `fullWidth`/`fullHeight` (see TemplateElement's own doc comment)
 *  override that axis to span the container edge-to-edge (x/w -> 0/
 *  containerW, y/h -> 0/containerH) regardless of whatever w/h a past
 *  drag/resize left stored. The STORED x/y/w/h are never mutated by this —
 *  it's purely a render-time override, so turning the toggle back off
 *  restores exactly whatever size the element had before, instead of
 *  having clobbered it. Used identically by every renderer (the Designer's
 *  own canvas, the real CgTemplateWidget.tsx output, CgOutputPage.tsx)
 *  so a full-bleed element tracks the SAME container size everywhere,
 *  never just in the editor's own preview.
 *  `containerW`/`containerH` is the template's own pixel canvas size for a
 *  top-level element, or the PARENT element's own w/h for a nested child
 *  (see CgTemplateDesigner.tsx's own parentEl?.w ?? widget.w convention). */
export function resolveElementBox(
  el: Pick<TemplateElement, 'x' | 'y' | 'w' | 'h' | 'fullWidth' | 'fullHeight'>,
  containerW: number,
  containerH: number,
): { x: number; y: number; w: number; h: number } {
  return {
    x: el.fullWidth ? 0 : el.x,
    y: el.fullHeight ? 0 : el.y,
    w: el.fullWidth ? containerW : el.w,
    h: el.fullHeight ? containerH : el.h,
  };
}
