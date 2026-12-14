import type React from "react"
import { memo, useEffect, useMemo, useState } from "react"
import { Layer, Source, useMap } from "react-map-gl/maplibre"
import type { LayerSpecification, SourceSpecification, StyleSpecification } from "maplibre-gl"
import { useAtomValue } from "jotai"
import { LAYER_SLOTS } from "./MapLayers"
import { buildingDefaultHeightAtom, customVectorSourcesAtom, vectorOverlayOrderAtom, vectorOverlaySharedAtom, vectorOverlayStylesAtom } from "@/lib/settings-atoms"
import type { VectorSourceEntry } from "@/lib/source-schema"
import { appFileUrl, expandCompactGeoJSON, findVectorSource, needsResolving, orderVectorSources, vectorStackMoves, resolveVectorUrl, vectorLayerSpecs, vectorParts, vectorSourceSpec, vectorStyleOf, type VectorOverlayStyle } from "@/lib/vector-sources"
import { acquireSprite, releaseSprite, routeGlyphs, spriteIdOf, spriteUrl, withSprite } from "@/lib/style-overlay"
import { sourceCredit } from "@/lib/source-credit"
import { joinedEntry, loadedVectorJoin, loadVectorJoin, type VectorJoinData } from "@/lib/vector-join"
import { VectorFeaturePopup } from "./VectorFeaturePopup"
import { loadLandmarksLib } from "./LandmarksLayers"
import { overlayDrawsRoofs, overlayExtrusionIds, roofFieldsOf } from "@/lib/vector-roofs-3d"

/**
 * Vector overlays of one view: the vector sources (the Library's building
 * footprints and the user's own, lib/vector-sources.ts) named by `ids`, each as its own vector
 * source and its fill / line / fill-extrusion layers at the VECTOR_OVERLAYS
 * slot: above the shading, under the contours. Every view mounts its own
 * copy inside its <Map>, so a source on view B never touches view A's map.
 *
 * MapLibre drapes fill and line layers on the terrain itself and stands the
 * extrusions on it; nothing here knows whether terrain is on.
 *
 * A click on a feature opens its card (VectorFeaturePopup), per view.
 */
export const VectorOverlayLayers = memo(({ ids, opacity = 1 }: { ids: string[]; opacity?: number }) => {
  const styles = useAtomValue(vectorOverlayStylesAtom)
  const customs = useAtomValue(customVectorSourcesAtom)
  const shared = useAtomValue(vectorOverlaySharedAtom)
  const order = useAtomValue(vectorOverlayOrderAtom)
  // The sidebar's order (its first on top), whatever order the link named them in.
  const entries = useMemo(() => orderVectorSources(ids.map((id) => findVectorSource(id, customs)).filter((e): e is VectorSourceEntry => !!e), order), [ids, customs, order])
  useVectorStackOrder(JSON.stringify(entries.map((e) => e.id)))
  return (
    <>
      {entries.map((entry) => {
        const id = entry.id
        const style = vectorStyleOf(entry, styles[id], shared)
        const scaled = opacity === 1 ? style : { ...style, opacity: style.opacity * opacity }
        if (entry.type === "style") return <StyleOverlay key={`${id}|${entry.url}`} entry={entry} opacity={scaled.opacity} />
        if (entry.type === "cityjson") return <CityJsonOverlay key={`${id}|${entry.url}`} entry={entry} style={scaled} />
        // A dataset in several archives (points and shapes): one source each,
        // the companions first so the points draw over the shapes.
        return vectorParts(entry).reverse().map((part) => (
          <TileOverlay key={`${part.id}|${part.url}|${part.type}`} entry={part} style={scaled} />
        ))
      })}
      <VectorFeaturePopup ids={ids} />
    </>
  )
})
VectorOverlayLayers.displayName = "VectorOverlayLayers"

/** Keeps the overlays' map layers stacked in the list's order (its first on
 *  top). Each overlay adds its layers when its address, file or style has
 *  come in, below the vector slot, so the last to arrive would draw on top
 *  whatever the list says: after each style change the layers are moved
 *  back in place when they are out of it (vectorStackMoves), which ends the
 *  loop its own moves start. `key`: the ids, top first, as JSON (a string, so the effect
 *  runs again only when the order changes). */
function useVectorStackOrder(key: string) {
  const { current: mapRef } = useMap()
  useEffect(() => {
    const map = mapRef?.getMap()
    const ids = JSON.parse(key) as string[]
    if (!map || ids.length < 2) return
    let frame = 0
    const restack = () => {
      frame = 0
      if (!map.style || !map.getLayer(LAYER_SLOTS.VECTOR_OVERLAYS)) return
      const moves = vectorStackMoves(map.getLayersOrder(), ids)
      if (!moves) return
      try { for (const id of moves) map.moveLayer(id, LAYER_SLOTS.VECTOR_OVERLAYS) } catch { /* removed meanwhile */ }
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(restack) }
    restack()
    map.on("styledata", schedule)
    return () => { map.off("styledata", schedule); if (frame) cancelAnimationFrame(frame) }
  }, [mapRef, key])
}

/** The entry's address: at once when it is fixed, after the resolver's
 *  answer when it rotates (Overture's release). */
function useResolvedUrl(entry: VectorSourceEntry): string | null {
  // A file the app serves itself ("/vector/…") sits under the site's base path.
  const fixed = appFileUrl(entry.url, import.meta.env.BASE_URL)
  const [url, setUrl] = useState<string | null>(needsResolving(entry) ? null : fixed)
  useEffect(() => {
    if (!needsResolving(entry)) { setUrl(fixed); return }
    let cancelled = false
    resolveVectorUrl(entry).then((u) => { if (!cancelled) setUrl(u) })
    return () => { cancelled = true }
  }, [entry, fixed])
  return url
}

// A KML or GPX source is fetched and converted to GeoJSON here (the drawing
// tools' reader, lib/remote-vector.ts), once per address and session; a
// "compact" GeoJSON file (short keys, shared values said once) is put back
// into plain features by expandCompactGeoJSON; an "arcgis" FeatureServer
// query is read page after page (lib/arcgis-features.ts).
const converted = new Map<string, Promise<GeoJSON.FeatureCollection>>()
function useConvertedData(entry: VectorSourceEntry, url: string | null): GeoJSON.FeatureCollection | null | undefined {
  const [data, setData] = useState<GeoJSON.FeatureCollection | null>(null)
  const format = entry.type === "geojson" ? entry.format : undefined
  useEffect(() => {
    if (!format || !url) { setData(null); return }
    let cancelled = false
    let p = converted.get(url)
    if (!p) {
      p = (format === "arcgis"
        ? import("@/lib/arcgis-features").then(({ fetchArcgisGeoJSON }) => fetchArcgisGeoJSON(url))
        : format === "compact"
        ? fetch(url).then(async (res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          return expandCompactGeoJSON((await res.json()) as GeoJSON.FeatureCollection)
        })
        // The reader's chunk and the file come down side by side.
        : Promise.all([
          import("@/lib/remote-vector"),
          fetch(url).then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.arrayBuffer() }),
        ]).then(([{ parseVector }, bytes]) => parseVector(bytes, format) as Promise<GeoJSON.FeatureCollection>)
      ).catch((e) => { converted.delete(url); throw e })
      converted.set(url, p)
    }
    p.then((fc) => { if (!cancelled) setData(fc) }).catch((e) => console.warn(`[vector overlay] ${entry.id}: ${e instanceof Error ? e.message : e}`))
    return () => { cancelled = true }
  }, [format, url, entry.id])
  // undefined: nothing to convert, the address is the data.
  return format ? data : undefined
}

/** The day's values joined to the entry's features (avalanche danger per
 *  region, lib/vector-join.ts): fetched once per entry and day, null until
 *  then and for an entry without a join. */
function useVectorJoin(entry: VectorSourceEntry): VectorJoinData | null {
  const { id, join } = entry
  const [data, setData] = useState<VectorJoinData | null>(() => (join ? loadedVectorJoin(id) ?? null : null))
  useEffect(() => {
    if (!join) { setData(null); return }
    let cancelled = false
    loadVectorJoin({ id, join }).then((d) => {
      if (cancelled) return
      if (!d) console.warn(`[vector overlay] ${id}: the day's values did not load`)
      setData(d)
    })
    return () => { cancelled = true }
  }, [id, join])
  return data
}

// <Layer> typed per layer type; the specs of lib/vector-sources.ts are plain
// objects (validated against MapLibre's style spec in its test).
const SpecLayer = Layer as unknown as React.ComponentType<Record<string, unknown>>

const TileOverlay: React.FC<{ entry: VectorSourceEntry; style: VectorOverlayStyle }> = ({ entry, style }) => {
  const url = useResolvedUrl(entry)
  const sourceId = `vector-overlay-${entry.id}`
  const data = useConvertedData(entry, url)
  const source = useMemo(() => (!url || data === null ? null : data ? { ...vectorSourceSpec(entry, url), data } : vectorSourceSpec(entry, url)), [entry, url, data])
  // A building with neither a height nor floors, in 3D: this many metres (0: left out).
  const defaultHeight = useAtomValue(buildingDefaultHeightAtom)
  // The categories of a joined source are written on the features' ids once
  // the day's values are in; the layer ids do not change.
  const join = useVectorJoin(entry)
  const layers = useMemo(() => vectorLayerSpecs(joinedEntry(entry, join), style, sourceId, defaultHeight), [entry, join, style, sourceId, defaultHeight])
  const roofs = overlayDrawsRoofs(entry, style)
  const walls = useMemo(() => (roofs ? overlayExtrusionIds(layers) : []), [roofs, layers])
  if (!source) return null
  // Keyed on the address: react-map-gl does not move a mounted source to
  // another URL, and a <Layer>'s source is fixed when it is created. The
  // layer ids carry their type (-fill, -line, -3d), so flat to 3D mounts
  // new layers instead of retyping one.
  return (
    <>
      <Source key={url} id={sourceId} {...(source as SourceSpecification & { type: "vector" })}>
        {layers.map((l) => (
          <SpecLayer key={l.id} beforeId={LAYER_SLOTS.VECTOR_OVERLAYS} {...l} source={sourceId} />
        ))}
      </Source>
      {/* Keyed on the walls' specs: the roofs wrap the walls' height paint,
          which react-map-gl overwrites when it updates a wall, so they are
          rebuilt with them. */}
      {walls.length > 0 && <OverlayRoofs key={`${url}|${JSON.stringify(layers.filter((l) => walls.includes(l.id)))}`} entry={entry} sourceId={sourceId} walls={walls} />}
    </>
  )
}

/**
 * Roof shapes on an overlay's 3D buildings in Color by roof shape
 * (lib/vector-roofs-3d.ts): maplibre-landmarks' RoofsLayer, the Landmarks'
 * roofs, on the overlay's own source and walls. The library is fetched on
 * first use (LandmarksLayers' loadLandmarksLib). Added once the walls are on
 * the map, again after a style change dropped it; removing it gives the
 * walls their own height paint back.
 */
const OverlayRoofs: React.FC<{ entry: VectorSourceEntry; sourceId: string; walls: string[] }> = ({ entry, sourceId, walls }) => {
  const { current: mapRef } = useMap()
  const [lib, setLib] = useState<Awaited<ReturnType<typeof loadLandmarksLib>> | null>(null)
  useEffect(() => {
    let cancelled = false
    loadLandmarksLib().then((l) => { if (!cancelled) setLib(l) }, (err) => console.warn("[vector overlay roofs] could not load the library", err))
    return () => { cancelled = true }
  }, [])
  useEffect(() => {
    const map = mapRef?.getMap()
    if (!map || !lib) return
    const id = `${sourceId}-roofs`
    let cancelled = false
    const ensure = () => {
      if (cancelled || !map.style || map.getLayer(id) || !map.getSource(sourceId) || !walls.every((w) => map.getLayer(w))) return
      try {
        map.addLayer(new lib.RoofsLayer({
          id, source: sourceId, extrusionLayer: walls, fields: roofFieldsOf(entry),
          // The walls keep the overlay's colors (by roof shape), not the facades'.
          wallColors: false, farCutoff: false,
          onError: (err) => console.warn("[vector overlay roofs]", err),
        }), map.getLayer(LAYER_SLOTS.VECTOR_OVERLAYS) ? LAYER_SLOTS.VECTOR_OVERLAYS : undefined)
      } catch (err) { console.warn("[vector overlay roofs]", err) }
    }
    ensure()
    map.on("styledata", ensure)
    map.on("sourcedata", ensure)
    return () => {
      cancelled = true
      map.off("styledata", ensure)
      map.off("sourcedata", ensure)
      try { if (map.style && map.getLayer(id)) map.removeLayer(id) } catch { /* the map is being torn down */ }
    }
  }, [mapRef, lib, entry, sourceId, walls])
  return null
}

const EMPTY_FC: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] }

/**
 * CityJSON buildings (roofer's LoD2.2, 3DBAG): the tiles over the view are
 * fetched and converted to roof parts with heights by lib/cityjson-loader.ts
 * (imported on demand, it brings proj4 and the FlatGeobuf reader), after
 * each move, and drawn as one GeoJSON source with the overlays' layers:
 * fill-extrusion in 3D, standing on the terrain as the footprints do.
 */
const CityJsonOverlay: React.FC<{ entry: VectorSourceEntry; style: VectorOverlayStyle }> = ({ entry, style }) => {
  const { current: mapRef } = useMap()
  const [data, setData] = useState<GeoJSON.FeatureCollection>(EMPTY_FC)
  const sourceId = `vector-overlay-${entry.id}`
  const url = appFileUrl(entry.url, import.meta.env.BASE_URL)
  useEffect(() => {
    const map = mapRef?.getMap()
    if (!map) return
    let cancelled = false
    let detach = () => {}
    import("@/lib/cityjson-loader").then(({ CityJsonSource }) => {
      if (cancelled) return
      const source = new CityJsonSource(entry, url)
      const update = () => {
        const b = map.getBounds(), c = map.getCenter()
        source.view({ bounds: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], center: [c.lng, c.lat], zoom: map.getZoom() }, (fc) => { if (!cancelled) setData(fc) })
      }
      update()
      map.on("moveend", update)
      detach = () => map.off("moveend", update)
    }).catch((e) => console.warn(`[cityjson overlay] ${entry.id}: ${e instanceof Error ? e.message : e}`))
    return () => { cancelled = true; detach() }
  }, [mapRef, entry, url])
  const layers = useMemo(() => vectorLayerSpecs(entry, style, sourceId), [entry, style, sourceId])
  const spec = useMemo(() => vectorSourceSpec(entry, url), [entry, url])
  return (
    <Source id={sourceId} type="geojson" data={data} attribution={spec.attribution}>
      {layers.map((l) => (
        <SpecLayer key={l.id} beforeId={LAYER_SLOTS.VECTOR_OVERLAYS} {...l} source={sourceId} />
      ))}
    </Source>
  )
}

const stylePromises = new Map<string, Promise<StyleSpecification>>()
const loadStyle = (url: string) => {
  let p = stylePromises.get(url)
  if (!p) {
    p = fetch(url).then((r) => r.json() as Promise<StyleSpecification>).catch((e) => { stylePromises.delete(url); throw e })
    stylePromises.set(url, p)
  }
  return p
}
// The source types whose spec takes an `attribution`.
const CREDITED_TYPES = new Set<string>(["vector", "raster", "raster-dem", "geojson"])
const OPACITY_PROPS: Record<string, string[]> = { fill: ["fill-opacity"], line: ["line-opacity"], symbol: ["icon-opacity", "text-opacity"], raster: ["raster-opacity"], "fill-extrusion": ["fill-extrusion-opacity"] }

/**
 * A whole MapLibre style drawn as an overlay (OpenFreeMap's Liberty): its
 * layers of the entry's `styleLayerTypes` and the sources they read are
 * installed on the map at the vector slot, ids prefixed, and removed on
 * unmount. Same approach as VectorBasemapLayer, which draws the full style
 * as the OSM basemap. Several styles share the map, each with its fonts and
 * its images (lib/style-overlay.ts): the map's glyphs address is the app's
 * router, told where this style's fonts are served, and the style's sprite
 * is added under an id of its own, its image names prefixed with it.
 */
const StyleOverlay: React.FC<{ entry: VectorSourceEntry; opacity: number }> = ({ entry, opacity }) => {
  const { current: mapRef } = useMap()
  const [installed, setInstalled] = useState(0)
  const prefix = `vector-overlay-${entry.id}-`
  // A style the app serves itself ("/styles/…") sits under the site's base path.
  const url = appFileUrl(entry.url, import.meta.env.BASE_URL)

  useEffect(() => {
    const map = mapRef?.getMap()
    if (!map) return
    let cancelled = false
    const added: { sources: string[]; layers: string[]; sprite?: string } = { sources: [], layers: [] }
    const install = (style: StyleSpecification) => {
      if (cancelled || !map.getStyle()) return
      const types = new Set<string>(entry.styleLayerTypes ?? ["fill", "line", "symbol", "fill-extrusion", "raster"])
      const layers = style.layers.filter((l) => types.has(l.type))
      routeGlyphs(map, layers as { layout?: Record<string, unknown> }[], style.glyphs)
      const sprite = spriteUrl(style.sprite, url, window.location.href)
      // Shared with any style already reading the same sprite (OpenFreeMap's
      // Liberty basemap, Bright, gpx.studio's Liberty Topo all name one):
      // the id it was added under, which the image names are prefixed with.
      const spriteId = sprite ? acquireSprite(map, sprite, spriteIdOf(entry.id)) : null
      if (spriteId) added.sprite = spriteId
      // The entry's credit on every source it adds, in place of the one its
      // TileJSON gives (MapLibre lets the source's own win): the style's
      // author (gpx.studio, Carte Facile) is named on the map, not only the
      // tiles' provider.
      const credit = sourceCredit(entry)
      const used = new Set(layers.map((l) => (l as { source?: string }).source).filter((s): s is string => !!s))
      for (const id of used) {
        const sid = prefix + id
        if (!map.getSource(sid) && style.sources[id]) {
          const spec = style.sources[id] as SourceSpecification
          map.addSource(sid, (credit && CREDITED_TYPES.has(spec.type) ? { ...spec, attribution: credit } : spec) as SourceSpecification)
          added.sources.push(sid)
        }
      }
      const before = map.getLayer(LAYER_SLOTS.VECTOR_OVERLAYS) ? LAYER_SLOTS.VECTOR_OVERLAYS : undefined
      for (const layer of layers) {
        const lid = prefix + layer.id
        if (map.getLayer(lid)) continue
        const spec = { ...(sprite ? withSprite(layer as { layout?: Record<string, unknown>; paint?: Record<string, unknown> }, spriteId ?? spriteIdOf(entry.id)) : layer), id: lid } as LayerSpecification & { source?: string }
        if (spec.source) spec.source = prefix + spec.source
        try { map.addLayer(spec, before); added.layers.push(lid) } catch { /* an unsupported layer must not sink the rest */ }
      }
      setInstalled((n) => n + 1)
    }
    loadStyle(url).then(install).catch(() => {})
    return () => {
      cancelled = true
      if (!map.getStyle()) return
      for (const id of added.layers) { try { if (map.getLayer(id)) map.removeLayer(id) } catch { /* torn down */ } }
      for (const id of added.sources) { try { if (map.getSource(id)) map.removeSource(id) } catch { /* torn down */ } }
      if (added.sprite) releaseSprite(map, added.sprite)
    }
  }, [mapRef, entry, prefix, url])

  // The overlay's opacity times each layer's own. A layer whose opacity is an
  // expression (Liberty fades some by zoom) keeps it at full opacity and
  // takes the plain number below it: a zoom expression cannot be multiplied.
  useEffect(() => {
    const map = mapRef?.getMap()
    if (!map?.getStyle()) return
    const set = map as unknown as { setPaintProperty: (id: string, name: string, value: unknown) => void }
    loadStyle(url).then((style) => {
      if (!map.getStyle()) return
      for (const layer of style.layers) {
        const lid = prefix + layer.id
        if (!map.getLayer(lid)) continue
        const paint = ((layer as { paint?: Record<string, unknown> }).paint ?? {})
        for (const p of OPACITY_PROPS[layer.type] ?? []) {
          const own = paint[p]
          const value = typeof own === "number" ? own * opacity : own === undefined ? opacity : opacity >= 1 ? own : opacity
          try { set.setPaintProperty(lid, p, value) } catch { /* removed meanwhile */ }
        }
      }
    }).catch(() => {})
  }, [mapRef, opacity, installed, prefix, url])

  return null
}
