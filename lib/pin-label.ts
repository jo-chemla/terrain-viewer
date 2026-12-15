// The elevation written beside the Elevation Picker's pins on the map: its
// text and the side of the pin it sits on. Pure, tested by
// lib/pin-label.test.ts; drawn by ElevationPickerSection.tsx.

/** What the panel reads, in short: metres, one decimal, a "+" above the local
 *  mean (LRM). "…" while it is being read, "No data" where there is none (the
 *  panel gives the reason). */
export function pinElevationText(p: { elevation: number | null; error?: string }, lrm: boolean): string {
  if (p.error) return "No data"
  if (p.elevation === null || !Number.isFinite(p.elevation)) return "…"
  return `${lrm && p.elevation > 0 ? "+" : ""}${p.elevation.toFixed(1)} m`
}

/** The gap between a pin's centre and its label, px. */
export const PIN_LABEL_OFFSET_PX = 12

/** The side a label goes on: right of the pin, away from the other pin when
 *  there are two (the line between them stays clear), and never on a side
 *  where it would run off the map or under the sidebar (`left` and `right`:
 *  the map's free extent on screen, in the units of `x`) while the other side
 *  has room. */
export function pinLabelSide(x: number, width: number, free: { left: number; right: number }, otherX?: number): "left" | "right" {
  const fitsRight = x + PIN_LABEL_OFFSET_PX + width <= free.right
  const fitsLeft = x - PIN_LABEL_OFFSET_PX - width >= free.left
  const want = otherX !== undefined && otherX > x ? "left" : "right"
  if (want === "right") return fitsRight || !fitsLeft ? "right" : "left"
  return fitsLeft || !fitsRight ? "left" : "right"
}
