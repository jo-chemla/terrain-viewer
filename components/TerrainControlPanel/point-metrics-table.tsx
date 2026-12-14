// The Elevation Picker's single-point table: the terrain's values at the one
// picked point (lib/point-metrics.ts computes them, ElevationPickerSection.tsx
// reads the DEM window). The elevation large on top, then lat/lng, slope and
// aspect; the other values in a fold, closed by default (pointMetricsMoreOpenAtom).
// One row a value, its unit, and a tooltip saying what it is and which viz
// mode shows it.
import type React from "react"
import { useState } from "react"
import { useAtom } from "jotai"
import { Check, ChevronDown, Copy } from "lucide-react"
import { Tip } from "@/components/ui/tooltip"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { cardinalOf, type PointMetrics } from "@/lib/point-metrics"
import { pointMetricsMoreOpenAtom, type PickedLngLat } from "@/lib/settings-atoms"

const fmt = (v: number | null | undefined, digits: number, unit: string) =>
  v === null || v === undefined || !Number.isFinite(v) ? "–" : `${v.toFixed(digits)}${unit}`

const Row: React.FC<{ label: string; tip: string; children: React.ReactNode }> = ({ label, tip, children }) => (
  <div className="flex items-center justify-between gap-2 min-w-0 px-2 py-0.5 text-xs odd:bg-muted/40">
    <Tip content={tip}><span className="text-muted-foreground cursor-help truncate">{label}</span></Tip>
    <span className="font-mono text-right shrink-0">{children}</span>
  </div>
)

const SUN_STATE: Record<NonNullable<PointMetrics["sun"]>["state"], string> = {
  lit: "Lit",
  self: "Faces away",
  cast: "In shadow",
  "below-horizon": "Sun down",
}

export const PointMetricsTable: React.FC<{
  point: PickedLngLat
  /** The view the point was read on, shown in a split. */
  view?: string
  lrm: boolean
  metrics: PointMetrics | null
  loading: boolean
  error?: string
  zoom: number | null
  resolutionM: number | null
  radii: { svf: number; openness: number; shadow: number }
  sun: { azimuthDeg: number; altitudeDeg: number }
}> = ({ point, view, lrm, metrics: m, loading, error, zoom, resolutionM, radii, sun }) => {
  const [copied, setCopied] = useState(false)
  const [moreOpen, setMoreOpen] = useAtom(pointMetricsMoreOpenAtom)
  const coords = `${point.lat.toFixed(6)}, ${point.lng.toFixed(6)}`
  const copy = async () => {
    try { await navigator.clipboard.writeText(coords); setCopied(true); setTimeout(() => setCopied(false), 1200) } catch { /* no clipboard */ }
  }
  const cell = resolutionM === null ? "" : resolutionM >= 10 ? `${resolutionM.toFixed(0)} m` : `${resolutionM.toFixed(1)} m`
  // What the footnote under the table used to say, now on the value itself.
  const elevationTip = [
    lrm
      ? "Height above (+) or below (−) the local neighbourhood mean (LRM), at the Sample Reference's radius, metres."
      : `Elevation of the terrain source${view ? ` of view ${view}` : ""} at the point, metres (the 3D mesh in 3D, the source's tiles in 2D).`,
    cell ? `Read on a ${cell} grid${zoom !== null ? ` (zoom ${zoom}, the tiles on screen)` : " (full resolution)"}.` : "",
    "The terrain's true heights, not exaggerated.",
  ].filter(Boolean).join(" ")
  return (
    <div className="rounded border border-border/60 overflow-hidden min-w-0" data-testid="point-metrics">
      <div className="px-2 pt-1.5 pb-1 min-w-0">
        <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
          {lrm ? "Height vs local mean" : "Elevation"}{view ? ` · view ${view}` : ""}
        </div>
        <Tip content={elevationTip}>
          <div className="cursor-help font-mono tabular-nums leading-tight truncate" data-testid="point-elevation">
            {point.error ? (
              <span className="text-xs text-muted-foreground">{point.error}</span>
            ) : point.elevation === null ? (
              <span className="text-2xl font-semibold text-muted-foreground">…</span>
            ) : (
              <>
                <span className="text-2xl font-semibold">{lrm && point.elevation > 0 ? "+" : ""}{point.elevation.toFixed(1)}</span>
                <span className="text-sm text-muted-foreground"> m</span>
              </>
            )}
          </div>
        </Tip>
      </div>
      <Row label="Lat, lng" tip="Latitude and longitude, WGS 84 degrees (6 decimals ≈ 11 cm). Click to copy.">
        <Tip content={copied ? "Copied" : "Copy the coordinates"}>
          <button type="button" onClick={copy} className="cursor-pointer inline-flex items-center gap-1 hover:text-foreground">
            {coords}
            {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3 text-muted-foreground" />}
          </button>
        </Tip>
      </Row>
      {loading && !error && <p className="px-2 py-1 text-xs text-muted-foreground">Reading the terrain around the point…</p>}
      {error && <p className="px-2 py-1 text-xs text-muted-foreground">{error}</p>}
      {m && (
        <>
          <Row label="Slope" tip="Steepest angle of the ground, degrees from horizontal (Horn's 3x3 gradient, as the Slope mode)">
            {fmt(m.slopeDeg, 1, "°")}
          </Row>
          <Row label="Aspect" tip="Compass direction the slope faces, downhill, degrees clockwise from north (as the Aspect mode). Flat ground has none.">
            {m.aspectDeg === null ? (m.slopeDeg !== null ? "flat" : "–") : `${m.aspectDeg.toFixed(0)}° ${cardinalOf(m.aspectDeg)}`}
          </Row>
          <Collapsible open={moreOpen} onOpenChange={setMoreOpen}>
            <CollapsibleTrigger className="flex items-center justify-between w-full px-2 py-1 text-xs text-muted-foreground hover:text-foreground border-t border-border/60 cursor-pointer">
              <span>More readings</span>
              <ChevronDown className={`h-3.5 w-3.5 transition-transform ${moreOpen ? "rotate-180" : ""}`} />
            </CollapsibleTrigger>
            <CollapsibleContent>
            <Row label="Sunlight" tip={`For the light of Hillshade and Hard Shadows (azimuth ${sun.azimuthDeg.toFixed(0)}°, altitude ${sun.altitudeDeg.toFixed(0)}°; the Datetime light and the Sun Shadow Calculator set it). In shadow: terrain toward the sun, within the Hard Shadows search radius (${radii.shadow} px, flat Earth), hides it. Faces away: the slope turns its back to the sun.`}>
              {m.sun ? SUN_STATE[m.sun.state] : "–"}
            </Row>
            <Row label="Sun incidence" tip="Angle between the sun and the perpendicular to the ground, degrees: 0° faces the sun square on, 90° and more gets none of it. Illumination is its cosine (Lambert), 0 in shadow.">
              {m.sun ? `${m.sun.incidenceDeg.toFixed(0)}° · ${(m.sun.illumination * 100).toFixed(0)} %` : "–"}
            </Row>
            <Row label="Sky view factor" tip={`Share of the sky visible from the point, percent: 100 on a plain or a summit, lower in a valley or a pit (8 directions, ${radii.svf} px search radius, as the Sky-View Factor mode)`}>
              {fmt(m.svfPct, 1, " %")}
            </Row>
            <Row label="Openness + / −" tip={`Positive openness: mean angle from the zenith to the horizon over 8 directions, degrees: 90° on a plain, more on ridges and summits, less in valleys. Negative: the same on the terrain turned upside down, more in valleys. ${radii.openness} px search radius, as the Openness mode.`}>
              {m.opennessPosDeg === null ? "–" : `${m.opennessPosDeg.toFixed(1)}° / ${fmt(m.opennessNegDeg, 1, "°")}`}
            </Row>
            <Row label="Curvature profile / plan" tip="Profile: curvature down the slope (where flow speeds up or slows down). Plan: across it (where flow spreads or gathers). Negative is convex (a brow, a ridge), positive concave (a foot of slope, a hollow). Per 100 m (x100 of 1/m), the Curvature mode's scale.">
              {m.curvature ? `${m.curvature.profile.toFixed(2)} / ${m.curvature.plan.toFixed(2)}` : "–"}
            </Row>
            <Row label="TPI" tip="Topographic Position Index: the point's height above (+) or below (−) the mean of its 8 neighbours, metres (as the TPI mode)">
              {fmt(m.tpiM, 2, " m")}
            </Row>
            <Row label="Roughness" tip="Highest minus lowest elevation of the point and its 8 neighbours, metres (as the Roughness mode)">
              {fmt(m.roughnessM, 2, " m")}
            </Row>
            <Row label="Ruggedness (TRI)" tip="Terrain Ruggedness Index: square root of the sum of the squared height differences to the 8 neighbours, metres (as the TRI mode)">
              {fmt(m.triM, 2, " m")}
            </Row>
            </CollapsibleContent>
          </Collapsible>
        </>
      )}
    </div>
  )
}
