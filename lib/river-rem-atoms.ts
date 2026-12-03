// What the River REM mode shares between its engine (in view A's map, see
// components/RiverRem/RiverRemLayers.tsx) and its sidebar panels. Nothing
// here is shareable state: every setting of the mode is in the URL (the
// `rem*` fields of QUERY_STATE_PARSERS). These are results and local UI.

import { atom } from "jotai"
import { atomWithStorage } from "jotai/utils"
import type { LngLat, TrendMethod } from "./river-rem"

export type RiverRemPhase = "idle" | "rivers" | "sampling" | "trend" | "ready" | "empty" | "error"

export interface RiverRemStatus {
  phase: RiverRemPhase
  /** One plain sentence for the panel. */
  message: string
  /** Set when asking again can help (Overpass busy or unreachable). */
  canRetry?: boolean
}

export const riverRemStatusAtom = atom<RiverRemStatus>({ phase: "idle", message: "" })

/** The rivers OpenStreetMap has in the searched box, longest first. */
export const riverRemRiversAtom = atom<{ name: string; kind: string; lengthM: number }[]>([])

/** Revision of the trend surface in lib/river-rem-protocol.ts: part of the
 *  tile URL, so a new one reloads the tiles. 0 = none yet. */
export const riverRemRevisionAtom = atom(0)

/** True once the REM has a picture on the map (its first trend's tiles
 *  drawn, or the Elevation display). Until then the map shows the hillshade
 *  even when the link turns it off (TerrainViewer.tsx): a REM link opens on
 *  shaded relief while the rivers are fetched and the trend built, not on
 *  the blank background. Stays true while a later trend is computed: the
 *  previous REM stays drawn meanwhile. */
export const riverRemShownAtom = atom(false)

/** Whether the REM is drawn. Only in rem mode (2026-12-04: the terrain mode
 *  no longer offers it, and a terrain link carrying `showRiverRem=1` draws
 *  none), where the Visualization Modes' River REM switch (`showRiverRem`)
 *  hides it; unset it is on, so every REM link opens as before. */
export function riverRemOn(state: { appMode?: string; showRiverRem?: boolean | null }): boolean {
  if (state.appMode !== "rem") return false
  return state.showRiverRem ?? true
}

/** The centerline in use, for drawing it on every view. */
export const riverRemLinesAtom = atom<LngLat[][]>([])

/** What the last computation used, for the panel's read-outs. */
export interface RiverRemInfo {
  riverLabel: string
  lengthM: number
  points: number
  spacingM: number
  sampleZoom: number
  neighbors: number
  sinuosity: number
  /** Water level at the upstream and downstream ends, after cleaning. */
  levelHigh: number
  levelLow: number
  /** Samples the cleaning moved by more than 10 cm. */
  corrected: number
  /** Time spent filling the trend grid, in ms, its size and the method. */
  buildMs: number
  gridW: number
  gridH: number
  method: TrendMethod
  /** Of buildMs, the part spent blending the creases (0: none). */
  blendMs: number
  /** Ground size of a trend cell, in metres. */
  cellM: number
  /** The jump flood ran on the GPU; false when it fell back to the distance transform. */
  gpu?: boolean
  /** Readings of the terrain per height, and the ground size of the pixel read. */
  perStation: number
  pixelM: number
  /** The largest drop left between two consecutive heights, in metres. */
  maxStep: number
  /** Terrain tiles read along the river, and how long that took (network included). */
  sampleTiles: number
  sampleMs: number
  /** Heights read from the nearest bank: the DEM has none on the water. */
  banks: number
}
export const riverRemInfoAtom = atom<RiverRemInfo | null>(null)

/** Bumped by the panel's Retry button; the engine asks Overpass again. */
export const riverRemRetryAtom = atom(0)

/** The drawn line the panel follows (a Terra Draw feature id): while it is
 *  set, edits to that feature are copied to `remLine` in the URL. Local: a
 *  link carries the line itself, not the drawing. */
export const riverRemDrawnIdAtom = atom<string | null>(null)

/** Fold state of the mode's own sidebar sections and of its group row. */
export const riverRemSectionsOpenAtom = atomWithStorage("riverRemSectionsOpen", { group: true, river: true, detrending: false, display: true })

/** The long work in progress, for the bottom toast: which of the four steps
 *  (1 centerline, 2 sampling, 3 detrending, 4 rendering), one line of
 *  detail, and how far the step is when that is known (0..1; undefined
 *  spins). Null when nothing is running. */
export interface RiverRemProgress { step: 1 | 2 | 3 | 4; detail: string; fraction?: number }
export const riverRemProgressAtom = atom<RiverRemProgress | null>(null)

/** Elevation display: lowest and highest height of the tiles in view A,
 *  followed while `remElevAuto` is on. */
export const riverRemElevRangeAtom = atom<{ min: number; max: number } | null>(null)

/** The mode's three sections, for the sidebar's fold all / expand all. */
export const RIVER_REM_SECTION_KEYS = ["river", "detrending", "display"] as const
export type RiverRemSectionKey = (typeof RIVER_REM_SECTION_KEYS)[number]
