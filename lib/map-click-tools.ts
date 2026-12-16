// The map tools that take over a click on the map, made mutually exclusive:
// switching one on switches the others off.
//
//   - Elevation Picker (elevationPickerActiveAtom)
//   - Sun Shadow Calculator (sunShadowActiveAtom)
//   - Georeference, placing control points (georefActiveAtom)
//   - the range pickers of Elevation Color (hypsoRangePickAtom: one click
//     sets the min or the max, then the tool goes off by itself)
//   - the Drawing tools: Select (editing drawings) and every drawing mode
//     (TerraDrawSystem's activeDrawModeAtom)
//
// Terra Draw has a built-in "static" mode that draws the features and
// ignores the pointer. While one of the tools above is on, the drawing
// tools sit in it, so a click on a drawn feature no longer also selects or
// drags it; when the tool goes off they return to Select. Picking Select or
// a drawing mode switches them off.
//
// The click-to-inspect popups (vector features, coverage footprints, Tells
// markers) stand aside while any tool is on.
//
//   node scripts/test-lib.mjs lib/map-click-tools.test.ts

export const CLICK_TOOLS = ["elevationPicker", "sunShadow", "georef", "hypsoRange"] as const
export type ClickTool = typeof CLICK_TOOLS[number]
export type ClickToolState = Record<ClickTool, boolean>

/** Terra Draw's pointer-ignoring mode, where the drawing tools wait while another tool is on. */
export const DRAW_IDLE_MODE = "static"

/** Whether the drawing tools are taking map clicks (Select edits drawings, the others draw). */
export const drawClaimsClicks = (mode: string) => mode !== DRAW_IDLE_MODE

/** Whether any click tool, the drawing tools included, has the map's clicks
 *  (the popups stand aside). Select alone does not count: it is the idle
 *  state of the drawing tools when no other tool is on. */
export const anyClickToolActive = (tools: Partial<ClickToolState>, drawMode: string) =>
  CLICK_TOOLS.some((t) => tools[t]) || (drawMode !== "select" && drawMode !== DRAW_IDLE_MODE)

/** The tools switched on between `prev` and `next` win: the others go off.
 *  Returns `next` unchanged when nothing was switched on. When two were
 *  switched on at once, the first in CLICK_TOOLS order wins. */
export function exclusiveClickTools(prev: ClickToolState, next: ClickToolState): ClickToolState {
  const turnedOn = CLICK_TOOLS.find((t) => next[t] && !prev[t])
  if (!turnedOn) return next
  return Object.fromEntries(CLICK_TOOLS.map((t) => [t, t === turnedOn])) as ClickToolState
}
