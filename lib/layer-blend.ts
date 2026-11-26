// Native layer blending (MapLibre GL JS 6.18 on): `fill-layer-blend`,
// `line-layer-blend` and `raster-layer-blend` composite a layer with what is
// drawn under it. The modes are NOT listed here: they are read at build time
// from the style spec bundled in the installed maplibre-gl (vite.config.ts,
// readLayerBlendModes, injected as __MAPLIBRE_LAYER_BLEND__), so a release
// that adds modes (the ten W3C ones merged upstream on 2026-11-26, PR 9143)
// shows them with no edit here, and a release without blending shows no
// control at all. Nothing in this file imports MapLibre or touches the DOM:
// the layer specs of lib/vector-sources.ts are built under Node too.
//
// Not the overlay split's blend (splitBlendMode, components/TerrainViewer.tsx),
// which is CSS mix-blend-mode between two map canvases.

export type LayerBlendKind = "fill" | "line" | "raster"
export type LayerBlendSupport = Readonly<Record<LayerBlendKind, readonly string[]>>

declare const __MAPLIBRE_LAYER_BLEND__: Partial<Record<LayerBlendKind, string[]>> | undefined

const NONE: LayerBlendSupport = { fill: [], line: [], raster: [] }

/** The modes of the installed MapLibre per layer type, "normal" included;
 *  empty lists where the release has no blending (or outside a Vite build,
 *  as in the Node tests). */
export const LAYER_BLEND_SUPPORT: LayerBlendSupport = (() => {
  try {
    const injected = typeof __MAPLIBRE_LAYER_BLEND__ !== "undefined" ? __MAPLIBRE_LAYER_BLEND__ : undefined
    if (!injected) return NONE
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((m): m is string => typeof m === "string") : [])
    return { fill: list(injected.fill), line: list(injected.line), raster: list(injected.raster) }
  } catch { return NONE }
})()

// The order of the CSS compositing spec, which the menus follow; a mode the
// installed spec lists and this does not goes after them.
const ORDER = ["normal", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "color-burn", "hard-light", "soft-light", "difference", "exclusion", "hue", "saturation", "color", "luminosity", "plus-lighter"]
const rank = (mode: string) => { const i = ORDER.indexOf(mode); return i === -1 ? ORDER.length : i }
const sorted = (modes: readonly string[]) => [...new Set(modes)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))

/** The modes offered for a raster overlay. */
export function rasterBlendModes(support: LayerBlendSupport = LAYER_BLEND_SUPPORT): string[] {
  return sorted(support.raster)
}

/** The modes offered for a vector overlay: those its fills AND its lines
 *  both have, since one choice styles both. */
export function vectorBlendModes(support: LayerBlendSupport = LAYER_BLEND_SUPPORT): string[] {
  return sorted(support.fill.filter((m) => support.line.includes(m)))
}

/** "plus-lighter" to "Plus lighter". */
export function blendLabel(mode: string): string {
  const words = mode.replace(/-/g, " ")
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** What each mode does, for the menu's hover text. */
export const BLEND_HINTS: Readonly<Record<string, string>> = {
  normal: "Drawn over what is under it",
  multiply: "Darkens: white disappears, dark stays (shading over imagery)",
  screen: "Lightens: black disappears, light stays",
  overlay: "More contrast: darks darker, lights lighter",
  darken: "The darker of the two",
  lighten: "The lighter of the two",
  "color-dodge": "Brightens what is under it, strongly",
  "color-burn": "Darkens what is under it, strongly",
  "hard-light": "Strong contrast, led by this layer",
  "soft-light": "Gentle contrast",
  difference: "What is the same turns black (change detection)",
  exclusion: "A softer difference",
  hue: "This layer's hue on what is under it",
  saturation: "This layer's saturation on what is under it",
  color: "This layer's colors, the light and shade of what is under it",
  luminosity: "This layer's light and shade, the colors of what is under it",
  "plus-lighter": "Adds the two (glow)",
}

/** The mode to hand MapLibre for a layer type: undefined for "normal", for
 *  no choice, and for a mode the installed release does not have (a choice
 *  saved under a newer release, or a hand-edited one), so a stale value
 *  never reaches the style validator. */
export function usableBlend(kind: LayerBlendKind, mode: string | null | undefined, support: LayerBlendSupport = LAYER_BLEND_SUPPORT): string | undefined {
  return mode && mode !== "normal" && support[kind].includes(mode) ? mode : undefined
}

type BlendableSpec = { type: string; paint: Record<string, unknown> }

/** The same layer specs with the mode on their fills and lines; circles and
 *  extrusions have no blend property and are returned as they are. */
export function withLayerBlend<T extends BlendableSpec>(specs: T[], mode: string | null | undefined, support: LayerBlendSupport = LAYER_BLEND_SUPPORT): T[] {
  if (!mode || mode === "normal") return specs
  return specs.map((spec) => {
    if (spec.type !== "fill" && spec.type !== "line") return spec
    const blend = usableBlend(spec.type, mode, support)
    return blend ? { ...spec, paint: { ...spec.paint, [`${spec.type}-layer-blend`]: blend } } : spec
  })
}

// ── Build time (vite.config.ts) ─────────────────────────────────────────────

/** The enum values of the three blend properties in the text of a maplibre-gl
 *  bundle (the dev build keeps the style spec as JSON-like object literals).
 *  Empty lists when a property is not there. */
export function parseLayerBlendModes(bundleText: string): Record<LayerBlendKind, string[]> {
  const out: Record<LayerBlendKind, string[]> = { fill: [], line: [], raster: [] }
  for (const kind of Object.keys(out) as LayerBlendKind[]) {
    // "fill-layer-blend": { "type": "enum", "values": { "normal": {}, ... } }
    const at = bundleText.search(new RegExp(`["']?${kind}-layer-blend["']?\\s*:\\s*\\{\\s*["']?type["']?\\s*:\\s*["']enum["']`))
    if (at === -1) continue
    const values = bundleText.indexOf("values", at)
    const open = values === -1 ? -1 : bundleText.indexOf("{", values)
    if (open === -1 || open - at > 400) continue
    let depth = 0, end = -1
    for (let i = open; i < bundleText.length && i < open + 4000; i++) {
      if (bundleText[i] === "{") depth++
      else if (bundleText[i] === "}" && --depth === 0) { end = i; break }
    }
    if (end === -1) continue
    // Keys at depth 1 of the values object.
    let d = 0
    const body = bundleText.slice(open, end + 1)
    for (const m of body.matchAll(/[{}]|["']?([a-z][a-z-]*)["']?\s*:/g)) {
      if (m[0] === "{") d++
      else if (m[0] === "}") d--
      else if (d === 1 && m[1]) out[kind].push(m[1])
    }
  }
  return out
}

/** The fallback when the bundle text cannot be read: the seven modes of the
 *  first release with blending, by version; nothing before it. */
export function layerBlendModesByVersion(version: string): Record<LayerBlendKind, string[]> {
  const [major, minor] = version.split(".").map((n) => parseInt(n, 10))
  const has = Number.isFinite(major) && Number.isFinite(minor) && (major > 6 || (major === 6 && minor >= 18))
  const seven = ["normal", "multiply", "screen", "overlay", "color", "luminosity", "plus-lighter"]
  return has ? { fill: [...seven], line: [...seven], raster: [...seven] } : { fill: [], line: [], raster: [] }
}
