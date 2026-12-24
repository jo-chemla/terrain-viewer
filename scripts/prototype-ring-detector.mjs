// A prototype, not a tool: finds closed ring banks (enclosures, ring ditches
// with their bank, barrow ditches) in a grid of local relief in metres, such
// as the metric local relief model (`modes=lrm&lrmMethod=gaussian` of the
// tile service). It is here to answer one question: does a ring detector fit
// the frame of the mound detector (packages/maplibre-dem-modes, /mounds)?
// See docs/content/docs/features/forest-screening.mdx, "Detectors".
//
// For each centre and each radius R of a ladder, the relief is read at K
// points of the circle of radius R and at the same bearings on the circles
// of 0.55 R (inside) and 1.45 R (outside). A bearing "holds" when the ring is
// higher than the mean of the two others by minHeightM or more. A ring is
// kept when enough bearings hold (completeness), which is what tells a closed
// bank from a straight one (a straight bank crosses a circle at two bearings).
// Nearby answers are merged, the most complete first.
//
// Not done: rectangles (the same idea with four sides and an angle), ditches
// (the sign turned), ovals, the cost on a whole tile pyramid, and any test
// on real sites. The output is a list of candidates for a person to look at.

/** @returns {{x:number,y:number,radiusM:number,heightM:number,completeness:number}[]} x, y in pixels. */
export function detectRings(relief, width, height, pixelM, { minRadiusM = 8, maxRadiusM = 60, radiusStep = 1.2, bearings = 24, minHeightM = 0.15, minCompleteness = 0.8, stride = 2 } = {}) {
  const at = (x, y) => {
    const xi = Math.round(x), yi = Math.round(y)
    return xi < 0 || yi < 0 || xi >= width || yi >= height ? NaN : relief[yi * width + xi]
  }
  const dirs = Array.from({ length: bearings }, (_, k) => [Math.cos((2 * Math.PI * k) / bearings), Math.sin((2 * Math.PI * k) / bearings)])
  const found = []
  for (let R = minRadiusM; R <= maxRadiusM; R *= radiusStep) {
    const r = R / pixelM
    if (r < 3) continue
    for (let y = 0; y < height; y += stride) for (let x = 0; x < width; x += stride) {
      let hold = 0, seen = 0, sum = 0
      for (const [dx, dy] of dirs) {
        const ring = at(x + dx * r, y + dy * r), inner = at(x + dx * r * 0.55, y + dy * r * 0.55), outer = at(x + dx * r * 1.45, y + dy * r * 1.45)
        if (!Number.isFinite(ring) || !Number.isFinite(inner) || !Number.isFinite(outer)) continue
        seen++
        const c = ring - (inner + outer) / 2
        sum += c
        if (c >= minHeightM) hold++
      }
      // A circle that leaves the grid or crosses holes is judged on what was read, if most of it was.
      if (seen < bearings * 0.9) continue
      const completeness = hold / seen
      if (completeness >= minCompleteness) found.push({ x, y, radiusM: R, heightM: sum / seen, completeness })
    }
  }
  found.sort((a, b) => b.completeness - a.completeness || b.heightM - a.heightM)
  const kept = []
  for (const f of found) {
    if (kept.some((k) => Math.hypot(k.x - f.x, k.y - f.y) * pixelM < Math.max(k.radiusM, f.radiusM))) continue
    kept.push(f)
  }
  return kept
}
