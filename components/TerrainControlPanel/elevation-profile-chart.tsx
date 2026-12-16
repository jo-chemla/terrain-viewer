import type React from "react"
import { useEffect, useRef, useState } from "react"
import type { ProfilePoint } from "@/lib/elevation-query"
import { Tip } from "@/components/ui/tooltip"
import { useAtomValue } from "jotai"
import { formatGrade, profileSlopes, slopeScheme, slopeSegments } from "@/lib/profile-slope"
import { profileSlopeSchemeAtom } from "@/lib/settings-atoms"

/** The slope bands' key, shown next to a chart drawn with colorBySlope:
 *  the bands of the chosen scheme (profileSlopeSchemeAtom). */
export const SlopeLegend: React.FC<{ className?: string }> = ({ className }) => {
  const scheme = slopeScheme(useAtomValue(profileSlopeSchemeAtom))
  return (
    <Tip content={`Grade along the line, up or down, smoothed over a window set by the sample spacing and the DEM's resolution. ${scheme.name}: ${scheme.basis}`}><span className={`inline-flex items-center gap-1.5 text-[10px] text-muted-foreground whitespace-nowrap ${className ?? ""}`}>
      <span>Slope ±{scheme.unit}</span>
      {scheme.classes.map((c) => (
        <span key={c.label} className="inline-flex items-center gap-0.5"><span className="inline-block h-2 w-2.5 rounded-[2px]" style={{ background: c.color }} />{c.label}</span>
      ))}
    </span></Tip>
  )
}

// Straight line-of-sight between the two endpoints, optionally raised by an equal
// mast/pole height at each end. A terrain sample "intrudes" when its ground rises
// above that sight line — i.e. it would block a view (or a taut cable) between the
// two masts. This is a 1-D line check, not a viewshed: it only answers "is the
// direct path between these two points clear?".
export interface LineOfSight {
  clear: boolean
  /** Greatest height (m) by which terrain rises above the sight line; 0 if clear. */
  maxIntrusionM: number
  totalDistanceM: number
}

function losElevationAt(distanceM: number, startElev: number, endElev: number, totalDistanceM: number): number {
  const t = totalDistanceM > 0 ? distanceM / totalDistanceM : 0
  return startElev + (endElev - startElev) * t
}

export function computeLineOfSight(points: ProfilePoint[], poleHeightM: number): LineOfSight | null {
  const valid = points.filter((p) => p.elevation !== null)
  if (valid.length < 2) return null
  const first = valid[0]
  const last = valid[valid.length - 1]
  const totalDistanceM = last.distanceM
  const startElev = (first.elevation as number) + poleHeightM
  const endElev = (last.elevation as number) + poleHeightM

  let maxIntrusionM = 0
  // Endpoints are the observers themselves — only the terrain strictly between
  // them can block the path.
  for (const p of valid) {
    if (p === first || p === last || p.elevation === null) continue
    const los = losElevationAt(p.distanceM, startElev, endElev, totalDistanceM)
    maxIntrusionM = Math.max(maxIntrusionM, p.elevation - los)
  }
  return { clear: maxIntrusionM <= 0, maxIntrusionM, totalDistanceM }
}

// Drawing size: the side-panel chart uses the defaults and scales; the
// docked one passes its real pixel size so text and strokes are not stretched.
const DEFAULT_W = 320
const DEFAULT_H = 150
const PAD = { l: 4, r: 4, t: 10, b: 4 }

// Self-contained inline-SVG elevation profile: filled terrain area + top line,
// the dashed straight line-of-sight between endpoints, and any terrain that
// intrudes above that sight line redrawn in red. Scales to its container width.
export const ElevationProfileChart: React.FC<{
  points: ProfilePoint[]
  poleHeightM: number
  /** The sample under the pointer (an index into `points`), null when the
   *  pointer leaves: the picker drops a marker on the map at that sample. */
  onHover?: (index: number | null) => void
  width?: number
  height?: number
  /** In a split: the view and colour of the main line, and the same line
   *  sampled on the other views' terrain sources, drawn with it. */
  label?: string
  color?: string
  series?: { label: string; color: string; points: ProfilePoint[] }[]
  /** The dashed sight line between the endpoints and the terrain above it in red. */
  showLineOfSight?: boolean
  /** Each line (and the main line's area) drawn in the slope bands of
   *  lib/profile-slope.ts instead of one color. */
  colorBySlope?: boolean
}> = ({ points, poleHeightM, onHover, width, height, label, color, series = [], showLineOfSight = false, colorBySlope = false }) => {
  // The slope bands of the chosen scheme (the select next to Color by slope).
  const slopeSchemeNow = slopeScheme(useAtomValue(profileSlopeSchemeAtom))
  const slopeClasses = slopeSchemeNow.classes
  const W = width && width > 40 ? width : DEFAULT_W
  const H = height && height > 40 ? height : DEFAULT_H
  const svgRef = useRef<SVGSVGElement | null>(null)
  // Zoomed window along the line, as a fraction of the total distance:
  // wheel zooms around the cursor, drag pans, double-click resets.
  const [win, setWin] = useState<[number, number]>([0, 1])
  const dragRef = useRef<{ x: number; win: [number, number] } | null>(null)
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const valid = points.filter((p) => p.elevation !== null)
  const drawable = valid.length >= 2
  // React's wheel listener is passive, so preventDefault there cannot keep
  // the sidebar from scrolling: a native, non-passive one on the SVG does.
  // Above the early return (hooks run in the same order every render), and
  // re-run when the SVG appears: it is not rendered while there is too
  // little data to draw.
  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const stop = (e: WheelEvent) => { e.preventDefault(); e.stopPropagation() }
    svg.addEventListener("wheel", stop, { passive: false })
    return () => svg.removeEventListener("wheel", stop)
  }, [drawable])
  if (!drawable) {
    return <p className="text-xs text-muted-foreground">Not enough terrain data along this line to draw a profile.</p>
  }

  const fullDistanceM = valid[valid.length - 1].distanceM
  const totalDistanceM = fullDistanceM
  const startElev = (valid[0].elevation as number) + poleHeightM
  const endElev = (valid[valid.length - 1].elevation as number) + poleHeightM

  const elevs = valid.map((p) => p.elevation as number)
  const losElevs = valid.map((p) => losElevationAt(p.distanceM, startElev, endElev, totalDistanceM))
  const seriesElevs = series.flatMap((s) => s.points.filter((p) => p.elevation !== null).map((p) => p.elevation as number))
  let minE = Math.min(...elevs, ...(showLineOfSight ? losElevs : []), ...seriesElevs)
  let maxE = Math.max(...elevs, ...(showLineOfSight ? losElevs : []), ...seriesElevs)
  if (maxE === minE) { maxE += 1; minE -= 1 }
  // A little headroom so the top line / LOS aren't flush against the frame.
  const margin = (maxE - minE) * 0.08
  minE -= margin
  maxE += margin

  // Horizontal scale over the zoomed window.
  const d0 = win[0] * fullDistanceM, d1 = win[1] * fullDistanceM
  const x = (d: number) => PAD.l + (d1 > d0 ? (d - d0) / (d1 - d0) : 0) * (W - PAD.l - PAD.r)
  // Pointer x (client) -> distance along the line, through the viewBox scale.
  const distanceAt = (clientX: number): number => {
    const svg = svgRef.current
    if (!svg) return 0
    const r = svg.getBoundingClientRect()
    const vx = ((clientX - r.left) / r.width) * W
    return d0 + Math.min(1, Math.max(0, (vx - PAD.l) / (W - PAD.l - PAD.r))) * (d1 - d0)
  }
  const nearestIndex = (d: number): number => {
    let best = 0, bestDiff = Infinity
    for (let i = 0; i < points.length; i++) {
      if (points[i].elevation === null) continue
      const diff = Math.abs(points[i].distanceM - d)
      if (diff < bestDiff) { bestDiff = diff; best = i }
    }
    return best
  }
  const setHover = (i: number | null) => { setHoverIdx(i); onHover?.(i) }
  // Mouse: hover follows, drag pans. Touch: a finger along the chart scrubs
  // the point on the map (no hover on a phone), double-tap resets the zoom.
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.pointerType === "touch") { setHover(nearestIndex(distanceAt(e.clientX))); return }
    if (dragRef.current) {
      const svg = svgRef.current!
      const r = svg.getBoundingClientRect()
      const dxFrac = ((e.clientX - dragRef.current.x) / r.width) * (dragRef.current.win[1] - dragRef.current.win[0])
      let a = dragRef.current.win[0] - dxFrac, b = dragRef.current.win[1] - dxFrac
      if (a < 0) { b -= a; a = 0 }
      if (b > 1) { a -= b - 1; b = 1 }
      setWin([a, b])
      return
    }
    setHover(nearestIndex(distanceAt(e.clientX)))
  }
  const onWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    const d = distanceAt(e.clientX) / (fullDistanceM || 1)
    const factor = e.deltaY > 0 ? 1.25 : 0.8
    let a = d - (d - win[0]) * factor, b = d + (win[1] - d) * factor
    if (b - a > 1) { a = 0; b = 1 }
    if (b - a < 0.02) return
    if (a < 0) { b -= a; a = 0 }
    if (b > 1) { a -= b - 1; b = 1 }
    setWin([a, b])
  }
  const hovered = hoverIdx !== null && points[hoverIdx] && points[hoverIdx].elevation !== null ? points[hoverIdx] : null
  const y = (e: number) => PAD.t + (1 - (e - minE) / (maxE - minE)) * (H - PAD.t - PAD.b)

  const terrainPts = valid.map((p) => `${x(p.distanceM).toFixed(1)},${y(p.elevation as number).toFixed(1)}`)
  const terrainLine = terrainPts.join(" ")
  const areaPath = `M ${x(valid[0].distanceM).toFixed(1)},${(H - PAD.b).toFixed(1)} L ${terrainPts.join(" L ")} L ${x(totalDistanceM).toFixed(1)},${(H - PAD.b).toFixed(1)} Z`

  // Intruding terrain segments (both endpoints above the sight line) drawn red.
  const intrusionSegments: string[] = []
  for (let i = 1; i < valid.length; i++) {
    const a = valid[i - 1]
    const b = valid[i]
    const aOver = (a.elevation as number) > losElevationAt(a.distanceM, startElev, endElev, totalDistanceM)
    const bOver = (b.elevation as number) > losElevationAt(b.distanceM, startElev, endElev, totalDistanceM)
    if (aOver || bOver) {
      intrusionSegments.push(`M ${x(a.distanceM).toFixed(1)},${y(a.elevation as number).toFixed(1)} L ${x(b.distanceM).toFixed(1)},${y(b.elevation as number).toFixed(1)}`)
    }
  }

  // Color by slope: per band, one path of the segments in it (area quads
  // down to the frame's floor for the main line, strokes for every line).
  // A segment takes the band of the mean grade of its two ends.
  const slopeBands = (pts: ProfilePoint[], withArea: boolean) => {
    const { grades } = profileSlopes(pts)
    const line = slopeClasses.map(() => [] as string[])
    const area = slopeClasses.map(() => [] as string[])
    // The same segments and bands as the line on the map (slopeSegments).
    for (const { from, to, band: k } of slopeSegments(pts, grades, slopeClasses)) {
      const a = pts[from], b = pts[to]
      const xa = x(a.distanceM).toFixed(1), ya = y(a.elevation as number).toFixed(1)
      const xb = x(b.distanceM).toFixed(1), yb = y(b.elevation as number).toFixed(1)
      line[k].push(`M ${xa},${ya} L ${xb},${yb}`)
      if (withArea) area[k].push(`M ${xa},${(H - PAD.b).toFixed(1)} L ${xa},${ya} L ${xb},${yb} L ${xb},${(H - PAD.b).toFixed(1)} Z`)
    }
    return { grades, line: line.map((l) => l.join(" ")), area: area.map((l) => l.join(" ")) }
  }
  const mainSlope = colorBySlope ? slopeBands(points, true) : null
  const seriesSlope = colorBySlope ? series.map((s) => slopeBands(s.points, false)) : []
  const hoveredGrade = mainSlope && hoverIdx !== null ? mainSlope.grades[hoverIdx] : null

  // A regular grid: per axis, the round step (1, 2 or 5 times a power of
  // ten) that cuts the visible range in about five. The two axes have their
  // own step (a profile is usually far longer than it is high), and the
  // vertical exaggeration that results is written on the chart.
  const niceStep = (range: number, parts = 5) => {
    const raw = Math.max(range, 1e-9) / parts
    const p = 10 ** Math.floor(Math.log10(raw))
    const m = raw / p
    return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p
  }
  const eStep = niceStep(maxE - minE, H > 220 ? 6 : 4)
  const dStep = niceStep(d1 - d0, W > 700 ? 10 : 5)
  const eTicks: number[] = []
  for (let e = Math.ceil(minE / eStep) * eStep; e <= maxE; e += eStep) eTicks.push(e)
  const dTicks: number[] = []
  for (let d = Math.ceil(d0 / dStep) * dStep; d <= d1; d += dStep) if (d > d0) dTicks.push(d)
  const exaggeration = ((H - PAD.t - PAD.b) / (maxE - minE)) / ((W - PAD.l - PAD.r) / Math.max(d1 - d0, 1e-9))
  const fmtTick = (m: number, step: number) => (step >= 1000 ? `${+(m / 1000).toFixed(1)} km` : step >= 1 ? `${Math.round(m)} m` : `${+m.toFixed(2)} m`)

  const fmt = (m: number) => (Math.abs(m) >= 1000 ? `${(m / 1000).toFixed(1)}km` : `${Math.round(m)}m`)

  return (
    <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="w-full h-auto text-foreground cursor-crosshair select-none" preserveAspectRatio="none" role="img" aria-label="Terrain elevation profile"
      style={{ touchAction: "none" }}
      onPointerMove={onMove} onPointerLeave={(e) => { dragRef.current = null; if (e.pointerType !== "touch") setHover(null) }} onWheel={onWheel}
      onPointerDown={(e) => {
        if (e.pointerType === "touch") { (e.currentTarget as SVGSVGElement).setPointerCapture(e.pointerId); setHover(nearestIndex(distanceAt(e.clientX))); return }
        dragRef.current = { x: e.clientX, win }
      }}
      onPointerUp={() => { dragRef.current = null }} onPointerCancel={() => { dragRef.current = null }}
      onDoubleClick={() => setWin([0, 1])}>
      <defs><clipPath id="profile-clip"><rect x={PAD.l} y={PAD.t} width={W - PAD.l - PAD.r} height={H - PAD.t - PAD.b} /></clipPath></defs>
      {/* frame */}
      <rect x={PAD.l} y={PAD.t} width={W - PAD.l - PAD.r} height={H - PAD.t - PAD.b} fill="none" stroke="currentColor" strokeOpacity={0.15} strokeWidth={1} />
      <g clipPath="url(#profile-clip)">
      {/* grid */}
      {eTicks.map((e) => <line key={`e${e}`} x1={PAD.l} x2={W - PAD.r} y1={y(e)} y2={y(e)} stroke="currentColor" strokeOpacity={0.12} strokeWidth={1} vectorEffect="non-scaling-stroke" />)}
      {dTicks.map((d) => <line key={`d${d}`} x1={x(d)} x2={x(d)} y1={PAD.t} y2={H - PAD.b} stroke="currentColor" strokeOpacity={0.12} strokeWidth={1} vectorEffect="non-scaling-stroke" />)}
      {/* terrain */}
      {mainSlope
        ? mainSlope.area.map((d, k) => d && <path key={`sa${k}`} d={d} fill={slopeClasses[k].color} fillOpacity={0.3} stroke={slopeClasses[k].color} strokeOpacity={0.3} strokeWidth={0.5} />)
        : <path d={areaPath} fill="currentColor" fillOpacity={0.08} />}
      {/* with slope colors, each line is a wide band of its slope classes
          under a thin core of its view's color, so the views stay apart */}
      {seriesSlope.map((b, si) => b.line.map((d, k) => d && <path key={`ss${si}-${k}`} d={d} fill="none" stroke={slopeClasses[k].color} strokeWidth={3.5} strokeLinecap="round" vectorEffect="non-scaling-stroke" />))}
      {series.map((s) => (
        <polyline key={s.label} points={s.points.filter((p) => p.elevation !== null).map((p) => `${x(p.distanceM).toFixed(1)},${y(p.elevation as number).toFixed(1)}`).join(" ")} fill="none" stroke={s.color} strokeWidth={colorBySlope ? 1 : 1.5} vectorEffect="non-scaling-stroke" />
      ))}
      {mainSlope?.line.map((d, k) => d && <path key={`sl${k}`} d={d} fill="none" stroke={slopeClasses[k].color} strokeWidth={3.5} strokeLinecap="round" vectorEffect="non-scaling-stroke" />)}
      {(!mainSlope || color) && <polyline points={terrainLine} fill="none" stroke={color ?? "currentColor"} strokeOpacity={color ? 1 : 0.7} strokeWidth={mainSlope ? 1 : color ? 1.5 : 1.25} vectorEffect="non-scaling-stroke" />}
      {/* line of sight */}
      {showLineOfSight && <line x1={x(0)} y1={y(startElev)} x2={x(totalDistanceM)} y2={y(endElev)} stroke="#f59e0b" strokeWidth={1.25} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />}
      {/* intrusions */}
      {showLineOfSight && intrusionSegments.map((d, i) => (
        <path key={i} d={d} fill="none" stroke="#ef4444" strokeWidth={2} vectorEffect="non-scaling-stroke" />
      ))}
      {/* endpoint dots (match the map marker colors) */}
      <circle cx={x(0)} cy={y(valid[0].elevation as number)} r={3} fill="var(--primary)" />
      <circle cx={x(totalDistanceM)} cy={y(valid[valid.length - 1].elevation as number)} r={2.5} fill="var(--background)" stroke="var(--primary)" strokeWidth={1.5} />
      {/* hover: a vertical rule and the sample, mirrored on the map */}
      {hovered && (
        <>
          <line x1={x(hovered.distanceM)} y1={PAD.t} x2={x(hovered.distanceM)} y2={H - PAD.b} stroke="currentColor" strokeOpacity={0.4} strokeWidth={1} vectorEffect="non-scaling-stroke" />
          <circle cx={x(hovered.distanceM)} cy={y(hovered.elevation as number)} r={3.5} fill="#ffffff" stroke="#111827" strokeWidth={1.25} vectorEffect="non-scaling-stroke" />
        </>
      )}
      </g>
      {hovered && (
        <text x={Math.min(W - PAD.r - 2, Math.max(PAD.l + 2, x(hovered.distanceM)))} y={PAD.t + 18} fontSize={9} fill="currentColor" textAnchor={x(hovered.distanceM) > W / 2 ? "end" : "start"}>{label && series.length ? `${label} ` : ""}{Math.round(hovered.elevation as number)} m{series.map((s) => { const e = hoverIdx !== null ? s.points[hoverIdx]?.elevation : null; return e == null ? "" : ` · ${s.label} ${Math.round(e)} m` }).join("")}{hoveredGrade != null ? ` · ${formatGrade(hoveredGrade, slopeSchemeNow.unit)}` : ""} · {fmt(hovered.distanceM)}</text>
      )}
      {/* legend: one coloured letter per view drawn */}
      {label && series.length > 0 && [{ label, color: color ?? "currentColor" }, ...series].map((s, i, all) => (
        <text key={s.label} x={W - PAD.r - 4 - (all.length - 1 - i) * 28} y={PAD.t + 9} fontSize={9} fontWeight={600} fill={s.color} textAnchor="end">▬ {s.label}</text>
      ))}
      {/* labels */}
      {eTicks.filter((e) => y(e) > PAD.t + 9 && y(e) < H - PAD.b - 10).map((e) => <text key={`el${e}`} x={PAD.l + 2} y={y(e) - 2} fontSize={8} fill="currentColor" fillOpacity={0.6}>{fmtTick(e, eStep)}</text>)}
      {dTicks.filter((d) => x(d) > PAD.l + 24 && x(d) < W - PAD.r - 44).map((d) => <text key={`dl${d}`} x={x(d) + 2} y={H - PAD.b - 2} fontSize={8} fill="currentColor" fillOpacity={0.6}>{fmtTick(d, dStep)}</text>)}
      <text x={PAD.l + 2} y={PAD.t + 8} fontSize={8} fill="currentColor" fillOpacity={0.6}><title>How much taller the relief is drawn than it is, against the horizontal scale</title>vertical ×{exaggeration >= 10 ? Math.round(exaggeration) : +exaggeration.toFixed(1)}</text>
      <text x={W - PAD.r - 2} y={H - PAD.b - 2} fontSize={9} fill="currentColor" fillOpacity={0.6} textAnchor="end">{win[0] > 0 || win[1] < 1 ? `${fmt(d0)} – ${fmt(d1)}` : fmt(totalDistanceM)}</text>
    </svg>
  )
}
