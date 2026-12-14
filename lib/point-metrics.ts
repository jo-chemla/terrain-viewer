// The terrain at one point, for the Elevation Picker's single-point table
// (components/TerrainControlPanel/ElevationPickerSection.tsx). Computed on a
// small DEM window around the point with the very kernels the viz-mode tiles
// use, so a value here is the value of the shading under the click:
//  - slope and aspect: the Horn gradient of slope-protocol.ts / aspect-protocol.ts
//  - curvature: curvature-protocol.ts (Laplacian, profile, plan; x 100)
//  - TPI, roughness, TRI: their protocols' 3x3 functions
//  - sky-view factor and openness: lib/horizon-kernel.ts on a one-pixel tile
//  - cast shadow: lib/shadow-kernel.ts's ray march (the Tiles renderer's
//    reference), within the Hard Shadows search radius, flat Earth
//  - sun incidence: the Lambert term of the slope and aspect for the shared
//    light (illuminationDir / illuminationAlt, which the Datetime light and
//    the Sun Shadow Calculator also drive)
// Pure: the window is read elsewhere (lib/elevation-query.ts's
// sampleClientElevationWindow). Tested in lib/point-metrics.test.ts.

import { aspectCompassDeg } from "./aspect-protocol"
import { computeCombined, computeProfileAndPlan } from "./curvature-protocol"
import { tpiValue } from "./tpi-protocol"
import { roughnessValue } from "./roughness-protocol"
import { triValue } from "./tri-protocol"
import { computeHorizonRows } from "./horizon-kernel"
import { buildShadowRay, computeShadowRowsMarch, type ShadowKernelInput } from "./shadow-kernel"
import { terrariumToElevation } from "./elevation-encoding"
import type { ElevationWindow } from "./normal-derived-protocol"

const RAD_TO_DEG = 180 / Math.PI
const DEG_TO_RAD = Math.PI / 180

/** A square elevation grid centred on the point: (2 radius + 1) cells a side,
 *  row 0 to the north, the point at (radius, radius). NaN = no data. */
export interface DemWindow {
  data: Float32Array
  radius: number
  /** Ground size of a cell, metres: east-west and north-south. */
  resXM: number
  resYM: number
}

export interface PointMetricsOptions {
  /** Sky-view factor search radius, cells (the mode's svfRadius). */
  svfRadiusPx?: number
  /** Openness search radius, cells (opennessRadius). */
  opennessRadiusPx?: number
  /** The light: compass azimuth and altitude, degrees. */
  sun?: { azimuthDeg: number; altitudeDeg: number }
  /** Hard Shadows search radius, cells (shadowRadiusPx). */
  shadowRadiusPx?: number
}

export interface PointMetrics {
  /** The window's centre cell, metres. */
  elevation: number | null
  slopeDeg: number | null
  /** Compass bearing the slope faces (downhill), null on flat ground. */
  aspectDeg: number | null
  /** The Curvature mode's values (x 100, per metre): Laplacian, profile, plan. */
  curvature: { combined: number; profile: number; plan: number } | null
  tpiM: number | null
  roughnessM: number | null
  triM: number | null
  /** 0-100 %, 100 = the whole sky visible. */
  svfPct: number | null
  /** Degrees, 90 on a plain. */
  opennessPosDeg: number | null
  opennessNegDeg: number | null
  sun: {
    /** Angle between the sun and the ground's normal, degrees (0 = facing it). */
    incidenceDeg: number
    /** cos(incidence), clamped at 0: the Lambert brightness, 0-1. */
    illumination: number
    /** "below-horizon": the sun is down; "self": the slope faces away;
     *  "cast": terrain toward the sun hides it; "lit". */
    state: "lit" | "self" | "cast" | "below-horizon"
  } | null
}

/** 3x3 elevation window of a cell, or null if any of it is missing. */
function window3(w: DemWindow, row: number, col: number): ElevationWindow | null {
  const side = 2 * w.radius + 1
  if (row < 1 || col < 1 || row > side - 2 || col > side - 2) return null
  const d = w.data
  const at = (r: number, c: number) => d[r * side + c]
  const win: ElevationWindow = {
    a0: at(row - 1, col - 1), a1: at(row - 1, col), a2: at(row - 1, col + 1),
    a3: at(row, col - 1), a4: at(row, col), a5: at(row, col + 1),
    a6: at(row + 1, col - 1), a7: at(row + 1, col), a8: at(row + 1, col + 1),
    invEwresXscale: 1 / w.resXM,
    invNsresYscale: 1 / w.resYM,
    groundResolutionM: (w.resXM + w.resYM) / 2,
  }
  for (const k of ["a0", "a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8"] as const) if (!Number.isFinite(win[k])) return null
  return win
}

/** The Horn gradient of slope-protocol.ts and aspect-protocol.ts: dx = west
 *  column minus east, dy = south row minus north, per metre, x 8. */
export function hornSlopeAspect(win: ElevationWindow): { slopeDeg: number; aspectDeg: number | null } {
  const dx = (win.a0 + win.a3 + win.a3 + win.a6 - (win.a2 + win.a5 + win.a5 + win.a8)) * win.invEwresXscale
  const dy = (win.a6 + win.a7 + win.a7 + win.a8 - (win.a0 + win.a1 + win.a1 + win.a2)) * win.invNsresYscale
  const slopeDeg = Math.atan(Math.sqrt(dx * dx + dy * dy) * (1 / 8)) * RAD_TO_DEG
  // Below a hundredth of a degree the direction is noise (Terrarium's 1/256 m).
  return { slopeDeg, aspectDeg: slopeDeg < 0.01 ? null : aspectCompassDeg(dx, dy) }
}

/** The centred sub-window of `radius` cells (the kernels want their halo to
 *  be exactly their radius). */
function subWindow(w: DemWindow, radius: number): { padded: Float32Array; stride: number } {
  const side = 2 * w.radius + 1
  const r = Math.max(0, Math.min(w.radius, Math.floor(radius)))
  const stride = 2 * r + 1
  const padded = new Float32Array(stride * stride)
  const off = w.radius - r
  for (let row = 0; row < stride; row++) padded.set(w.data.subarray((row + off) * side + off, (row + off) * side + off + stride), row * stride)
  return { padded, stride }
}

function horizonValue(w: DemWindow, radiusPx: number, aggregate: "svf" | "openness", sign: 1 | -1): number | null {
  const r = Math.min(w.radius, Math.floor(radiusPx))
  if (r < 1) return null
  const { padded, stride } = subWindow(w, r)
  const out = new Uint8ClampedArray(4)
  computeHorizonRows({
    padded, stride, n: 1, nearRadiusPx: r, groundResolutionM: (w.resXM + w.resYM) / 2,
    sign, fast: false, aggregate, farRings: [],
  }, 0, 1, out)
  return terrariumToElevation(out[0], out[1], out[2])
}

function castShadow(w: DemWindow, radiusPx: number, azimuthDeg: number, altitudeDeg: number): boolean {
  const r = Math.min(w.radius, Math.floor(radiusPx))
  if (r < 1) return false
  const { padded, stride } = subWindow(w, r)
  const az = azimuthDeg * DEG_TO_RAD
  // shadow-protocol.ts's convention: azimuth 0 (north) steps toward row - 1.
  const input: ShadowKernelInput = {
    padded, stride, n: 1, radiusPx: r, dRow: -Math.cos(az), dCol: Math.sin(az),
    groundResM: (w.resXM + w.resYM) / 2, altitudeRad: altitudeDeg * DEG_TO_RAD,
  }
  const out = new Uint8ClampedArray(4)
  computeShadowRowsMarch(input, buildShadowRay(input), 0, 1, out)
  return out[3] === 255
}

export function computePointMetrics(w: DemWindow, opts: PointMetricsOptions = {}): PointMetrics {
  const c = w.radius
  const side = 2 * w.radius + 1
  const centre = w.data[c * side + c]
  const win = window3(w, c, c)
  const elevation = Number.isFinite(centre) ? centre : null
  const sa = win ? hornSlopeAspect(win) : null
  const curv = win ? { combined: computeCombined(win), ...computeProfileAndPlan(win) } : null

  let sun: PointMetrics["sun"] = null
  if (opts.sun && sa) {
    const alt = opts.sun.altitudeDeg * DEG_TO_RAD
    const s = sa.slopeDeg * DEG_TO_RAD
    const rel = ((opts.sun.azimuthDeg - (sa.aspectDeg ?? 0)) * DEG_TO_RAD)
    const cosI = Math.sin(alt) * Math.cos(s) + Math.cos(alt) * Math.sin(s) * Math.cos(rel)
    const incidenceDeg = Math.acos(Math.max(-1, Math.min(1, cosI))) * RAD_TO_DEG
    let state: "lit" | "self" | "cast" | "below-horizon"
    if (opts.sun.altitudeDeg <= 0) state = "below-horizon"
    else if (cosI <= 0) state = "self"
    else if (castShadow(w, opts.shadowRadiusPx ?? w.radius, opts.sun.azimuthDeg, opts.sun.altitudeDeg)) state = "cast"
    else state = "lit"
    sun = { incidenceDeg, illumination: state === "lit" ? Math.max(0, cosI) : 0, state }
  }

  const opennessR = opts.opennessRadiusPx ?? 8
  const pos = elevation === null ? null : horizonValue(w, opennessR, "openness", 1)
  const neg = elevation === null ? null : horizonValue(w, opennessR, "openness", -1)
  return {
    elevation,
    slopeDeg: sa?.slopeDeg ?? null,
    aspectDeg: sa?.aspectDeg ?? null,
    curvature: curv,
    tpiM: win ? tpiValue(win) : null,
    roughnessM: win ? roughnessValue(win) : null,
    triM: win ? triValue(win) : null,
    svfPct: elevation === null ? null : horizonValue(w, opts.svfRadiusPx ?? 8, "svf", 1),
    // The kernel bakes openness re-centred on 0 (value - 90°).
    opennessPosDeg: pos === null ? null : 90 + pos,
    opennessNegDeg: neg === null ? null : 90 + neg,
    sun,
  }
}

const CARDINALS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"]
/** 16-point compass name of a bearing. */
export function cardinalOf(deg: number): string {
  return CARDINALS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16]
}
