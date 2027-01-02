// node scripts/test-lib.mjs lib/vector-sources.test.ts   (offline)
import test from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { join } from "node:path"
import { readFileSync } from "node:fs"
import { sourceKind } from "./source-schema"
import {
  VECTOR_LIBRARY, findVectorSource, needsResolving, resolveVectorUrl, resetVectorResolvers, vectorLayerSpecs, vectorSourceSpec,
  vectorStyleOf, vectorLegend, darken, VECTOR_FOOTPRINT_MINZOOM, vectorParts, categoryExpression, hasCategories,
  appFileUrl, isAppFile, splitAlpha, withAlpha, vectorLibraryGroups, vectorSearchText, VECTOR_LIBRARY_GROUPS,
  drawsPoints, expandCompactGeoJSON, pointRadiusExpression, POINT_RADIUS_MAX, POINT_RADIUS_MIN,
  orderVectorSources, moveInOrder, vectorOverlayOfLayer, vectorStackMoves,
} from "./vector-sources"
import { mergeNewDefaults } from "./default-list"
import { searchLibrary } from "./library-search"
import { retiredHeritageSource, RETIRED_HERITAGE_SOURCES } from "./fixtures/retired-heritage-sources"

// The style validator MapLibre itself runs, found through maplibre-gl (it is
// not a dependency of the app by name).
const fromRoot = createRequire(join(process.cwd(), "package.json"))
const { validateStyleMin } = createRequire(fromRoot.resolve("maplibre-gl/package.json"))("@maplibre/maplibre-gl-style-spec") as { validateStyleMin: (style: unknown) => { message: string }[] }

const overture = findVectorSource("overture-buildings")!
const vida = findVectorSource("vida-open-buildings")!
const osm = findVectorSource("osm-buildings-openfreemap")!
const liberty = findVectorSource("osm-liberty-lines-labels")!
const catalog = (latest: unknown) => (async () => ({ ok: true, json: async () => ({ latest }) })) as unknown as typeof fetch

test("every library entry is a vector source with a licence and a credit", () => {
  assert.ok(VECTOR_LIBRARY.length >= 4)
  const ids = new Set<string>()
  for (const s of VECTOR_LIBRARY) {
    assert.equal(sourceKind(s), "vector", s.id)
    assert.ok(!ids.has(s.id), `duplicate id ${s.id}`); ids.add(s.id)
    assert.ok(s.licenseName && s.attribution && s.infoUrl && s.description, `${s.id}: licence, credit, page, description`)
    // An address, or a file the app serves itself (public/vector/, pulled from
    // the dataset-indexes release; public/styles/, tracked, for a style).
    assert.ok(/^https:\/\//.test(s.url) || /^\/vector\/[\w-]+\.geojson$/.test(s.url) || (s.type === "style" && /^\/styles\/[\w-]+\.json$/.test(s.url)), s.id)
    if (s.type !== "style" && s.type !== "geojson" && s.type !== "cityjson") assert.ok(s.sourceLayers?.length, `${s.id}: source layers`)
    for (const c of s.companions ?? []) assert.ok(/^https:\/\//.test(c.url) && c.sourceLayers?.length, `${s.id}: companion`)
    for (const c of s.categories ?? []) assert.ok(/^#[0-9a-f]{6}$/.test(c.color) && c.field && c.label, `${s.id}: category ${c.label}`)
  }
})

test("sourceKind reads vector from its transports, and leaves the others", () => {
  assert.equal(sourceKind({ type: "pmtiles" }), "vector")
  assert.equal(sourceKind({ type: "mvt" }), "vector")
  assert.equal(sourceKind({ type: "terrarium" }), "terrain")
  assert.equal(sourceKind({ type: "tms" }), "raster")
  assert.equal(sourceKind({ type: "tilejson" }), "terrain")
})

test("Overture's address follows the catalog's latest release", async () => {
  assert.ok(needsResolving(overture) && !needsResolving(vida))
  resetVectorResolvers()
  assert.equal(await resolveVectorUrl(overture, catalog("2027-01-20.0")), "https://tiles.overturemaps.org/2027-01-20.0/buildings.pmtiles")
  assert.equal(await resolveVectorUrl(vida), vida.url)
})

test("a catalog that fails or answers nonsense falls back to the pinned release, and is asked again", async () => {
  resetVectorResolvers()
  const failing = (async () => { throw new Error("offline") }) as unknown as typeof fetch
  assert.equal(await resolveVectorUrl(overture, failing), `https://tiles.overturemaps.org/${overture.fallbackRelease}/buildings.pmtiles`)
  assert.equal(await resolveVectorUrl(overture, catalog("../evil?x=")), `https://tiles.overturemaps.org/${overture.fallbackRelease}/buildings.pmtiles`)
  assert.equal(await resolveVectorUrl(overture, catalog("2027-02-17.0")), "https://tiles.overturemaps.org/2027-02-17.0/buildings.pmtiles")
})

test("source specs: a PMTiles archive as a pmtiles:// template with the entry's zooms, a TileJSON by its address", () => {
  const spec = vectorSourceSpec(vida, vida.url)
  assert.deepEqual(spec.tiles, [`pmtiles://${vida.url}/{z}/{x}/{y}`])
  assert.equal(spec.maxzoom, 15)
  // The credit of the attribution line: the short one, linked to the licence, escaped.
  assert.equal(spec.attribution, `<a href="${vida.licenseUrl}" target="_blank" rel="noopener noreferrer">${vida.shortAttribution!.replace(/&/g, "&amp;")}</a>`)
  assert.equal(vectorSourceSpec({ ...vida, shortAttribution: undefined, attribution: "<b>mine</b>", infoUrl: undefined }, vida.url).attribution, "&lt;b&gt;mine&lt;/b&gt;")
  const tj = vectorSourceSpec(osm, osm.url)
  assert.equal(tj.url, osm.url)
  assert.equal(tj.tiles, undefined)
})

test("styles: what an entry cannot honor is put back", () => {
  assert.equal(vectorStyleOf(vida, { mode: "3d", colorBy: "height" }).mode, "flat")
  assert.equal(vectorStyleOf(vida, { mode: "3d", colorBy: "height" }).colorBy, "source")
  assert.equal(vectorStyleOf(osm, { colorBy: "source" }).colorBy, "single")
  assert.equal(vectorStyleOf(overture).colorBy, "source")
  assert.equal(vectorStyleOf(osm).color, osm.color)
  assert.equal(vectorStyleOf(osm, { opacity: 7 }).opacity, 1)
})

test("layers: flat is fill plus line, 3D is extrusions with the parts and without the buildings that have parts", () => {
  const flat = vectorLayerSpecs(overture, vectorStyleOf(overture), "p")
  assert.deepEqual(flat.map((l) => l.id), ["p-building-fill", "p-building-line"])
  assert.ok(flat.every((l) => l.minzoom >= VECTOR_FOOTPRINT_MINZOOM))
  const noLine = vectorLayerSpecs(overture, vectorStyleOf(overture, { outline: false }), "p")
  assert.deepEqual(noLine.map((l) => l.type), ["fill"])
  const solid = vectorLayerSpecs(overture, vectorStyleOf(overture, { mode: "3d" }), "p")
  assert.deepEqual(solid.map((l) => l.id), ["p-building-line", "p-building-3d", "p-building_part-3d"])
  assert.match(JSON.stringify(solid[1].filter), /has_parts/)
  assert.doesNotMatch(JSON.stringify(solid[2].filter), /has_parts/)
  assert.deepEqual(vectorLayerSpecs(liberty, vectorStyleOf(liberty), "p"), [])
})

test("the default height: the extrusions' fallback, and 0 leaves the buildings without one out", () => {
  const style = vectorStyleOf(overture, { mode: "3d" })
  const at = (m: number) => vectorLayerSpecs(overture, style, "p", m)
  assert.match(JSON.stringify(at(12)[1].paint["fill-extrusion-height"]), /,12]]$/)
  assert.doesNotMatch(JSON.stringify(at(12)[1].filter), /"height"/, "a height of its own is not required")
  for (const l of at(0)) assert.match(JSON.stringify(l.filter), /"height"/, `${l.id} keeps only buildings with a height or floors`)
  assert.doesNotMatch(JSON.stringify(vectorLayerSpecs(overture, vectorStyleOf(overture), "p", 0)[0].filter), /"height"/, "footprints: all of them")
})

test("every layer of every entry and style is valid MapLibre style", () => {
  for (const entry of VECTOR_LIBRARY) {
    if (entry.type === "style") continue
    for (const mode of ["flat", "3d"] as const) for (const colorBy of ["single", "source", "height"] as const) for (const outline of [true, false]) {
      for (const defaultHeight of [4, 0]) {
        const layers = vectorLayerSpecs(entry, vectorStyleOf(entry, { mode, colorBy, outline }), "p", defaultHeight).map((l) => ({ ...l, source: "s" }))
        const errors = validateStyleMin({ version: 8, sources: { s: vectorSourceSpec(entry, "https://example.com/a.pmtiles") }, layers })
        assert.deepEqual(errors.map((e) => e.message), [], `${entry.id} ${mode} ${colorBy} ${defaultHeight} m`)
      }
    }
  }
})

test("legend and outline shade", () => {
  assert.deepEqual(vectorLegend(vida, vectorStyleOf(vida)).map(([l]) => l), ["OpenStreetMap", "Google", "Microsoft", "other"])
  assert.equal(vectorLegend(osm, vectorStyleOf(osm)).length, 0)
  assert.ok(vectorLegend(osm, vectorStyleOf(osm, { colorBy: "height" })).length > 3)
  assert.equal(darken("#ffffff", 0.5), "#808080")
})

test("one color per origin, the same on every source", () => {
  const colorOf = (id: string, label: string) => findVectorSource(id)!.categories!.find((c) => c.label === label)!.color
  for (const label of ["OpenStreetMap", "Google", "Microsoft"]) assert.equal(colorOf("overture-buildings", label), colorOf("vida-open-buildings", label), label)
  assert.equal(findVectorSource("osm-buildings-openfreemap")!.color, colorOf("overture-buildings", "OpenStreetMap"))
})

test("categories: a value, one of several values, or any non-empty value; the first match wins", () => {
  const heritage = findVectorSource("hwai-heritage-osm")!
  const condition = findVectorSource("hwai-heritage-osm-condition")!
  assert.ok(hasCategories(heritage) && !hasCategories(osm))
  const any = JSON.stringify(categoryExpression(heritage, "#000000"))
  assert.match(any, /"!=",\["to-string",\["get","historic"\]\],""/)
  const several = JSON.stringify(categoryExpression(condition, "#000000"))
  assert.match(several, /"in",\["to-string",\["get","status"\]\],\["literal",\["demolished","razed"\]\]/)
  assert.equal(categoryExpression(osm, "#123456"), "#123456")
})

test("the shared style: flat or 3D and color by for every source, each falling back to what it has", () => {
  const heritage = findVectorSource("hwai-heritage-wikidata")!
  assert.equal(vectorStyleOf(overture, {}, { mode: "3d", colorBy: "auto" }).mode, "3d")
  assert.equal(vectorStyleOf(vida, {}, { mode: "3d", colorBy: "height" }).mode, "flat")
  assert.equal(vectorStyleOf(vida, {}, { mode: "3d", colorBy: "height" }).colorBy, "source")
  assert.equal(vectorStyleOf(overture, { colorBy: "single" }, { mode: "flat", colorBy: "auto" }).colorBy, "source")
  assert.equal(vectorStyleOf(overture, {}, { mode: "flat", colorBy: "single" }).colorBy, "single")
  assert.equal(vectorStyleOf(heritage, {}, { mode: "flat", colorBy: "height" }).colorBy, "source")
  assert.equal(vectorStyleOf(osm, {}, { mode: "flat", colorBy: "auto" }).colorBy, "single")
})

test("companions are sources of their own; a GeoJSON source has no source-layer; heritage points draw at every zoom", () => {
  const heritage = findVectorSource("hwai-heritage-osm")!
  const parts = vectorParts(heritage)
  assert.deepEqual(parts.map((p) => p.id), ["hwai-heritage-osm", "hwai-heritage-osm--1"])
  assert.match(parts[1].url, /shapes\.pmtiles$/)
  assert.deepEqual(parts[1].sourceLayers, ["shapes"])
  assert.equal(parts[1].companions, undefined)
  const points = vectorLayerSpecs(parts[0], vectorStyleOf(parts[0]), "p")
  assert.deepEqual(points.map((l) => l.type), ["circle"])
  assert.equal(points[0].minzoom, 0)
  assert.deepEqual(vectorLayerSpecs(parts[1], vectorStyleOf(parts[1]), "p").map((l) => l.type), ["fill", "line", "line"])
  const unesco = findVectorSource("unesco-world-heritage")!
  assert.equal(vectorSourceSpec(unesco, unesco.url).type, "geojson")
  assert.equal(vectorSourceSpec(unesco, unesco.url).data, unesco.url)
  const layer = vectorLayerSpecs(unesco, vectorStyleOf(unesco), "p")[0]
  assert.equal(layer["source-layer"], undefined)
  assert.equal(layer.id, "p-data-point")
  // The components: the open-geodata PMTiles, layer "components" (its metadata), overzoomed past 9.
  const unescoParts = findVectorSource("unesco-world-heritage-components")!
  const spec = vectorSourceSpec(unescoParts, unescoParts.url)
  assert.equal(spec.type, "vector")
  assert.deepEqual(spec.tiles, ["pmtiles://https://terria-catalog.prod.heritagewatch.ai/exports/unesco-open-components.pmtiles/{z}/{x}/{y}"])
  assert.equal(spec.maxzoom, 9)
  assert.equal(vectorLayerSpecs(unescoParts, vectorStyleOf(unescoParts), "p")[0]["source-layer"], "components")
})

test("UNESCO: the open files of the open-geodata catalog only (built from whc001), never UNESCO's restricted server", () => {
  for (const id of ["unesco-world-heritage", "unesco-world-heritage-components"]) {
    const e = findVectorSource(id)!
    assert.match(e.url, /^https:\/\/terria-catalog\.prod\.heritagewatch\.ai\/exports\/unesco-open-(sites|components)\.(geojson|pmtiles)$/)
    assert.ok(!/unesco-sites\.geojson|unesco-whs\.pmtiles/.test(e.url))
    assert.match(e.attribution ?? "", /UNESCO World Heritage Centre, data\.unesco\.org whc001, CC BY-SA 4\.0/)
    assert.equal(e.licenseUrl, "https://creativecommons.org/licenses/by-sa/4.0/")
    // Colored by category, the List in Danger first (danger is a boolean: "true" once made text).
    assert.deepEqual(e.categories?.map((c) => [c.field, c.value]), [["danger", "true"], ["category", "Cultural"], ["category", "Natural"], ["category", "Mixed"]])
  }
})

test("the Library's order: heritage as the Heritage map lists it, then UNESCO's list and components", () => {
  const heritage = VECTOR_LIBRARY.filter((s) => s.libraryGroup === "heritage").map((s) => s.id)
  assert.deepEqual(heritage, ["hwai-heritage-osm", "hwai-heritage-wikidata", "hwai-heritage-osm-condition", "hwai-heritage-inventories", "unesco-world-heritage", "unesco-world-heritage-components", "merimee-monuments-historiques", "known-mounds-wikidata", "known-mounds-osm", "known-mounds-inventories"])
  // The overlays removed on 2026-12-10 and not restored on 2026-12-13 are
  // gone from the Library (a saved list or a link naming one finds nothing).
  for (const r of RETIRED_HERITAGE_SOURCES) assert.equal(findVectorSource(r.id), undefined, r.id)
  assert.deepEqual(vectorLibraryGroups().map((g) => g.key), ["buildings", "heritage", "timeatlas", "landcover", "snow-weather", "reference"])
  assert.deepEqual(vectorLibraryGroups().find((g) => g.key === "landcover")!.rows.map((s) => s.id), ["overture-land-cover", "overture-land-use", "ign-ocsge-couverture", "ign-ocsge-usage", "ign-ocsge-couverture-2017-2020", "ign-ocsge-usage-2017-2020"])
  // Every group in use is in the registry (a title and a blurb).
  for (const s of VECTOR_LIBRARY) assert.ok(VECTOR_LIBRARY_GROUPS.some((g) => g.key === s.libraryGroup), `${s.id}: group ${s.libraryGroup}`)
  // An unknown group still gets a section, after the others.
  assert.deepEqual(vectorLibraryGroups([{ ...vida, libraryGroup: "zzz" }, overture]).map((g) => g.key), ["buildings", "zzz"])
})

test("the Library's search finds a source by its name, its keywords and its group", () => {
  const find = (q: string) => searchLibrary(VECTOR_LIBRARY, vectorSearchText, q).map((s) => s.id)
  assert.deepEqual(find("land cover"), ["overture-land-cover", "overture-land-use", "ign-ocsge-couverture", "ign-ocsge-usage", "ign-ocsge-couverture-2017-2020", "ign-ocsge-usage-2017-2020"])
  assert.ok(find("inventories").includes("hwai-heritage-inventories"))
  assert.ok(find("unesco").includes("unesco-world-heritage") && find("unesco").includes("unesco-world-heritage-components"))
  assert.ok(find("heritage").length >= 6)
  assert.deepEqual(find("vida"), ["vida-open-buildings"])
})

test("styles from gpx.studio, Carte Facile and swisstopo: found by name, credited, not in the default list", () => {
  const find = (q: string) => searchLibrary(VECTOR_LIBRARY, vectorSearchText, q).map((s) => s.id)
  const gpx = ["gpx-liberty-satellite", "gpx-liberty-topo-lines-labels", "gpx-osm-lines-labels"]
  assert.deepEqual(find("gpx"), gpx)
  assert.deepEqual(find("gpx.studio"), gpx)
  assert.deepEqual(find("swisstopo"), ["swisstopo-lightbasemap-labels"])
  assert.ok(find("carte facile").includes("ign-carte-facile-aerial") && find("plan ign").includes("ign-carte-facile-aerial"))
  const defaults = /VECTOR_LIBRARY_DEFAULT_IDS = \[([^\]]*)\]/.exec(readFileSync(join(process.cwd(), "lib", "settings-atoms.ts"), "utf8"))![1]
  for (const id of [...gpx, "ign-carte-facile-aerial", "swisstopo-lightbasemap-labels"]) {
    const s = findVectorSource(id)!
    assert.equal(s.type, "style", id); assert.equal(s.libraryGroup, "reference", id)
    assert.ok(!defaults.includes(`"${id}"`), `${id}: not a default`)
    assert.deepEqual(vectorLayerSpecs(s, vectorStyleOf(s), "p"), [], `${id}: drawn by its style, not by the app's layers`)
    assert.ok(!drawsPoints(s))
  }
  for (const id of gpx) {
    const s = findVectorSource(id)!
    // gpx.studio's site and repository, OpenFreeMap, OpenMapTiles, OpenStreetMap.
    for (const who of ["gpx.studio", "https://gpx.studio", "https://github.com/gpxstudio/styles", "OpenFreeMap", "OpenMapTiles", "OpenStreetMap contributors"]) assert.ok(s.attribution!.includes(who), `${id}: ${who}`)
    assert.match(s.url, /^\/styles\/gpx-[\w-]+\.json$/)
    assert.equal(s.infoUrl, "https://github.com/gpxstudio/styles")
    assert.match(s.description!, /left out/)
  }
  // The copies the app serves: every tile, font and image address open and
  // keyless (no gpx.studio host, which answers no other site; no MapTiler),
  // every font one OpenFreeMap serves, the credits and the changes written in.
  const OFM_FONTS = new Set(["Noto Sans Regular", "Noto Sans Bold", "Noto Sans Italic"])
  for (const id of [...gpx, "ign-carte-facile-aerial"]) {
    const s = findVectorSource(id)!
    const style = JSON.parse(readFileSync(join(process.cwd(), "public", s.url), "utf8"))
    const addresses = JSON.stringify([style.sources, style.glyphs, style.sprite])
    assert.ok(!/gpx\.studio|maptiler|key=|token/i.test(addresses), `${id}: ${addresses}`)
    assert.equal(style.glyphs, "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf", id)
    for (const src of Object.values(style.sources) as { url?: string; tiles?: string[] }[]) {
      assert.ok(src.url === "https://tiles.openfreemap.org/planet" || src.tiles?.every((t) => t.startsWith("https://data.geopf.fr/tms/1.0.0/PLAN.IGN/")), `${id}: ${JSON.stringify(src)}`)
    }
    const used = new Set(style.layers.map((l: { source?: string }) => l.source).filter(Boolean))
    for (const src of used) assert.ok(style.sources[src as string], `${id}: layer of a dropped source ${src}`)
    const fonts = new Set<string>()
    JSON.stringify(style.layers.map((l: { layout?: Record<string, unknown> }) => l.layout?.["text-font"])).replace(/"(Noto[^"]*|[A-Z][a-z]+ [^"]*)"/g, (_m, f) => (fonts.add(f), ""))
    for (const f of fonts) assert.ok(OFM_FONTS.has(f), `${id}: font ${f}`)
    assert.ok(style.metadata["terrain-viewer:credit"] && style.metadata["terrain-viewer:license"] && style.metadata["terrain-viewer:changes"].length, id)
  }
  // Made as overlays over imagery, drawn whole; the two cut from a full map
  // keep their lines and labels; swisstopo's, its labels.
  assert.equal(findVectorSource("gpx-liberty-satellite")!.styleLayerTypes, undefined)
  assert.equal(findVectorSource("ign-carte-facile-aerial")!.styleLayerTypes, undefined)
  assert.deepEqual(findVectorSource("gpx-liberty-topo-lines-labels")!.styleLayerTypes, ["line", "symbol"])
  assert.deepEqual(findVectorSource("gpx-osm-lines-labels")!.styleLayerTypes, ["line", "symbol"])
  const swiss = findVectorSource("swisstopo-lightbasemap-labels")!
  assert.deepEqual(swiss.styleLayerTypes, ["symbol"])
  assert.match(swiss.url, /^https:\/\/vectortiles\.geo\.admin\.ch\//)
  assert.deepEqual(swiss.bounds, [5.9, 45.8, 10.55, 47.85])
  assert.match(swiss.attribution!, /swisstopo/)
})

test("land use and land cover: Overture's base archive through the resolver, colored by class, no outlines, drawn from a usable zoom", async () => {
  const cover = findVectorSource("overture-land-cover")!, use = findVectorSource("overture-land-use")!
  resetVectorResolvers()
  assert.equal(await resolveVectorUrl(cover, catalog("2027-03-19.0")), "https://tiles.overturemaps.org/2027-03-19.0/base.pmtiles")
  assert.equal(await resolveVectorUrl(use, catalog("2027-03-19.0")), "https://tiles.overturemaps.org/2027-03-19.0/base.pmtiles")
  for (const [entry, layer, minzoom] of [[cover, "land_cover", 9], [use, "land_use", 13]] as const) {
    const style = vectorStyleOf(entry)
    assert.equal(style.colorBy, "source", entry.id)
    assert.equal(style.outline, false, `${entry.id}: a mosaic of classes has no outlines by default`)
    assert.equal(vectorStyleOf(entry, { outline: true }).outline, true, "the user's choice wins")
    const layers = vectorLayerSpecs(entry, style, "p")
    assert.deepEqual(layers.map((l) => l.id), [`p-${layer}-fill`])
    assert.equal(layers[0].minzoom, minzoom)
    assert.equal(vectorSourceSpec(entry, "https://x/base.pmtiles").minzoom, minzoom)
    assert.ok(vectorLegend(entry, style).length >= 10)
    assert.ok(!entry.heightField, "no heights: not a building source")
  }
  const ocs = findVectorSource("ign-ocsge-couverture")!
  assert.equal(ocs.type, "mvt")
  assert.deepEqual(vectorSourceSpec(ocs, ocs.url).tiles, [ocs.url])
  assert.equal(vectorSourceSpec(ocs, ocs.url).minzoom, 13)
  // A color per class, each value once: a polygon cannot match two.
  for (const id of ["overture-land-cover", "overture-land-use", "ign-ocsge-couverture", "ign-ocsge-usage", "ign-ocsge-couverture-2017-2020", "ign-ocsge-usage-2017-2020"]) {
    const values = findVectorSource(id)!.categories!.flatMap((c) => (Array.isArray(c.value) ? c.value : [c.value]))
    assert.equal(new Set(values).size, values.length, id)
  }
})

test("an entry's filter joins every layer; outlines only draws a line in the fill color and nothing else", () => {
  const inv = findVectorSource("hwai-heritage-inventories")!
  const [points, shapes] = vectorParts(inv)
  assert.equal(shapes.polygonFill, false)
  assert.equal(points.filter, undefined, "the companion's filter is its own")
  const style = vectorStyleOf(inv)
  const layers = vectorLayerSpecs(shapes, style, "p")
  assert.deepEqual(layers.map((l) => `${l.id}:${l.type}`), ["p-shapes-line:line", "p-shapes-path:line"])
  assert.ok(Array.isArray(layers[0].paint["line-color"]), "the category color, not a dark outline")
  for (const l of layers) {
    assert.equal((l.filter as unknown[])[0], "all")
    assert.match(JSON.stringify(l.filter), /EPSG:4326/)
  }
  // No fill and no extrusion whatever the style asks for.
  const forced = vectorLayerSpecs({ ...shapes, heightField: "height" }, { ...style, mode: "3d", outline: false }, "p")
  assert.ok(forced.every((l) => l.type === "line"))
  // A source without a filter keeps the plain geometry test.
  assert.equal((vectorLayerSpecs(overture, vectorStyleOf(overture), "p")[0].filter as unknown[])[0], "match")
})

test("a sample place is at or past the zoom its layers draw from (Zoom to's last resort)", () => {
  for (const s of VECTOR_LIBRARY) if (s.sample) assert.ok(s.sample.zoom >= (s.minzoom ?? 0), `${s.id}: sample zoom`)
})

test("a file of the app's own origin sits under the base path; any other address is left alone", () => {
  // UNESCO's list as the app served it until 2026-12-14 (scripts/build-unesco-vectors.mjs, the fallback).
  const unesco = { ...findVectorSource("unesco-world-heritage")!, url: "/vector/unesco-world-heritage.geojson" }
  assert.ok(isAppFile(unesco.url) && !isAppFile("//example.com/x") && !isAppFile(vida.url))
  assert.equal(appFileUrl(unesco.url, "/"), "/vector/unesco-world-heritage.geojson")
  assert.equal(appFileUrl(unesco.url, "/terrain-viewer/"), "/terrain-viewer/vector/unesco-world-heritage.geojson")
  assert.equal(appFileUrl(unesco.url, "/terrain-viewer"), "/terrain-viewer/vector/unesco-world-heritage.geojson")
  assert.equal(appFileUrl(vida.url, "/terrain-viewer/"), vida.url)
  assert.ok(!needsResolving(unesco))
})

test("one opacity per overlay: the picker's #rrggbbaa is the color and the row's opacity", () => {
  assert.equal(withAlpha("#7ebc6f", 0.7), "#7ebc6fb3")
  assert.equal(withAlpha("#7EBC6F", 1), "#7ebc6fff")
  assert.equal(withAlpha("#7ebc6fb3", 0), "#7ebc6f00", "an alpha already there is replaced")
  assert.deepEqual(splitAlpha("#ff000080"), { color: "#ff0000", opacity: 0.5 })
  assert.deepEqual(splitAlpha("#FF0000"), { color: "#ff0000" }, "no alpha typed: the opacity is left as it is")
  assert.deepEqual(splitAlpha("#f008"), { color: "#ff0000", opacity: 0.53 })
  assert.deepEqual(splitAlpha(withAlpha("#123456", 0.7)), { color: "#123456", opacity: 0.7 })
  assert.deepEqual(splitAlpha("nonsense"), { color: "#f97316" })
})

test("a KML or GPX source hands the map its converted features in place of the address", () => {
  const kml = { id: "vec-k", name: "K", kind: "vector", section: "custom", type: "geojson", format: "kml", url: "https://example.com/a.kml", geometries: ["polygon", "line", "point"] } as const
  const spec = vectorSourceSpec(kml as never, kml.url)
  assert.equal(spec.type, "geojson")
  assert.equal(spec.data, kml.url, "the renderer replaces it with the converted collection")
  const layers = vectorLayerSpecs(kml as never, vectorStyleOf(kml as never), "p").map((l) => ({ ...l, source: "s" }))
  assert.deepEqual(validateStyleMin({ version: 8, sources: { s: { type: "geojson", data: { type: "FeatureCollection", features: [] } } }, layers }).map((e) => e.message), [])
})

test("a list property: a category matches one of its items, whole items only", () => {
  const wikidata = findVectorSource("hwai-heritage-wikidata")!
  assert.equal(wikidata.categoryLabel, "Heritage class")
  const expr = JSON.stringify(categoryExpression(wikidata, "#000000"))
  // Between separators: Q358 (heritage site) is not found in Q3581.
  assert.match(expr, /\["in",",Q358,",\["concat",",",\["to-string",\["get","cls"\]\],","\]\]/)
  assert.match(expr, /\["in",",designated,",/)
  // Gone first, then the classes; every one of the Heritage map's 40 classes once.
  assert.equal(wikidata.categories![0].field, "gone")
  const ids = wikidata.categories!.filter((c) => c.separator === ",").flatMap((c) => (Array.isArray(c.value) ? c.value : [c.value!]))
  assert.equal(ids.filter((v) => /^Q\d+$/.test(v)).length, 40)
  assert.equal(new Set(ids).size, ids.length)
  const legend = vectorLegend(wikidata, vectorStyleOf(wikidata)).map(([l]) => l)
  assert.equal(legend.length, 13)
  assert.equal(legend.at(-1), "other")
  const errors = validateStyleMin({ version: 8, sources: { s: vectorSourceSpec(wikidata, "https://example.com/a.pmtiles") }, layers: vectorLayerSpecs(wikidata, vectorStyleOf(wikidata), "p").map((l) => ({ ...l, source: "s" })) })
  assert.deepEqual(errors.map((e) => e.message), [])
})

test("point size: a radius per source, scaled by zoom, kept in range, offered where points are drawn", () => {
  const wikidata = findVectorSource("hwai-heritage-wikidata")!
  assert.deepEqual(pointRadiusExpression(), ["interpolate", ["linear"], ["zoom"], 3, 1.6, 9, 3, 16, 6], "the default is what was drawn before")
  assert.deepEqual(pointRadiusExpression(12), ["interpolate", ["linear"], ["zoom"], 3, 3.2, 9, 6, 16, 12])
  assert.equal(vectorStyleOf(wikidata).pointRadius, 6)
  assert.equal(vectorStyleOf(wikidata, { pointRadius: 99 }).pointRadius, POINT_RADIUS_MAX)
  assert.equal(vectorStyleOf(wikidata, { pointRadius: 0 }).pointRadius, POINT_RADIUS_MIN)
  const circle = vectorLayerSpecs(wikidata, vectorStyleOf(wikidata, { pointRadius: 10 }), "p").find((l) => l.type === "circle")!
  assert.deepEqual(circle.paint["circle-radius"], pointRadiusExpression(10))
  assert.ok(drawsPoints(wikidata) && drawsPoints(findVectorSource("hwai-heritage-osm-condition")!) && drawsPoints(findVectorSource("unesco-world-heritage")!))
  assert.ok(!drawsPoints(overture) && !drawsPoints(liberty) && !drawsPoints(findVectorSource("ign-ocsge-couverture")!))
})

test("OCS GE: IGN's own colors, one per code; both vintages; the entry renamed keeps its id", () => {
  const cover = findVectorSource("ign-ocsge-couverture")!, use = findVectorSource("ign-ocsge-usage")!
  assert.equal(cover.categories!.length, 14)
  assert.equal(use.categories!.length, 20)
  const colorOf = (e: typeof cover, code: string) => e.categories!.find((c) => c.value === code)!.color
  // Every code, its name and its color (R, G, B) as IGN's content description
  // gives them: "OCS GE NG, Descriptif de contenu", revision of June 2026,
  // section 5.1 (class OCCUPATION_SOL), column RVB,
  // https://data.geopf.fr/annexes/ressources/documentation/DC_OCSGE_NG.pdf.
  // The Géoplateforme's style files agree on all 34 colors
  // (https://data.geopf.fr/annexes/ressources/vectorTiles/styles/OCSGE/ocsge_couverture.json
  // and ocsge_usage.json); the names are the document's, which the usage
  // style file only has as layer ids. Compared 2026-11-27.
  const OFFICIAL: [string, string, number, number, number][] = [
    ["CS1.1.1.1", "Zones bâties", 255, 55, 122], ["CS1.1.1.2", "Zones non bâties", 255, 145, 145],
    ["CS1.1.2.1", "Zones à matériaux minéraux", 255, 255, 153], ["CS1.1.2.2", "Zones à autres matériaux composites", 166, 77, 0],
    ["CS1.2.1", "Sols nus", 204, 204, 204], ["CS1.2.2", "Surfaces d'eau", 0, 204, 242], ["CS1.2.3", "Névés et glaciers", 166, 230, 204],
    ["CS2.1.1.1", "Peuplements de feuillus", 128, 255, 0], ["CS2.1.1.2", "Peuplements de conifères", 0, 166, 0], ["CS2.1.1.3", "Peuplements mixtes", 128, 190, 0],
    ["CS2.1.2", "Formations arbustives et sous-arbrisseaux", 166, 255, 128], ["CS2.1.3", "Autres formations ligneuses", 230, 128, 0],
    ["CS2.2.1", "Formations herbacées", 204, 242, 77], ["CS2.2.2", "Autres formations non ligneuses", 204, 255, 204],
    ["US1.1", "Agriculture", 255, 255, 168], ["US1.2", "Sylviculture", 0, 128, 0], ["US1.3", "Activités d'extraction", 166, 0, 204],
    ["US1.4", "Pêche et aquaculture", 0, 0, 153], ["US1.5", "Autres productions primaires", 153, 102, 51],
    ["US2", "Production secondaire", 229, 229, 229], ["US3", "Production tertiaire", 255, 140, 0], ["US235", "Usage mixte", 230, 0, 77],
    ["US4.1.1", "Réseaux routiers", 204, 0, 0], ["US4.1.2", "Réseaux ferrés", 90, 90, 90], ["US4.1.3", "Réseaux aériens", 230, 204, 230],
    ["US4.1.4", "Réseaux de transport fluvial et maritime", 0, 102, 255], ["US4.1.5", "Autres réseaux de transport", 102, 0, 51],
    ["US4.2", "Services de logistique et de stockage", 255, 0, 0], ["US4.3", "Réseaux d'utilité publique", 255, 75, 0],
    ["US5", "Usage résidentiel", 190, 9, 97], ["US6.1", "Zones en transition", 255, 77, 255], ["US6.2", "Zones abandonnées", 64, 64, 64],
    ["US6.3", "Sans usage", 240, 240, 40], ["US6.6", "Usage inconnu", 255, 204, 0],
  ]
  const hex = (r: number, g: number, b: number) => "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")
  assert.equal(OFFICIAL.length, 34)
  for (const [code, label, r, g, b] of OFFICIAL) {
    const e = code.startsWith("CS") ? cover : use
    const row = e.categories!.find((c) => c.value === code)
    assert.ok(row, code)
    assert.equal(row!.color, hex(r, g, b), code)
    assert.equal(row!.label, label, code)
    // The feature card names a code the same way, in both entries.
    for (const entry of [cover, use]) {
      const field = entry.popup!.fields!.find((x) => x.field === (code.startsWith("CS") ? "code_cs" : "code_us"))!
      assert.equal((field.values as Record<string, string>)[code], `${label} (${code})`, `${entry.id} ${code}`)
    }
  }
  assert.equal(colorOf(cover, "CS1.1.1.1"), "#ff377a")
  assert.equal(colorOf(use, "US235"), "#e6004d")
  for (const e of [cover, use]) {
    const old = findVectorSource(`${e.id}-2017-2020`)!
    assert.equal(old.url, e.url.replace("2021-2023", "2017-2020"))
    assert.deepEqual(old.categories, e.categories)
    assert.deepEqual(old.bounds, e.bounds)
  }
  const condition = findVectorSource("hwai-heritage-osm-condition")!
  assert.equal(condition.name, "OSM destroyed and disappeared features (HW.ai)")
  assert.ok(!/heritage/i.test(condition.shortName!))
})

test("compact GeoJSON: short keys named, shared values put back, a feature's own value wins", () => {
  const compact = {
    type: "FeatureCollection", keys: { n: "name", r: "ref", i: "id_no" },
    shared: { by: "id_no", values: { 9: { property: "Serial", category: "Cultural", danger: true }, 12: { property: "Other", name: "never" } } },
    features: [
      { type: "Feature", properties: { n: "North", r: "9-001", i: 9 }, geometry: { type: "Point", coordinates: [1, 2] } },
      { type: "Feature", properties: { n: "Mine", i: 12, extra: 1 }, geometry: { type: "Point", coordinates: [3, 4] } },
      { type: "Feature", properties: { n: "Alone", i: 404 }, geometry: null },
    ],
  }
  const out = expandCompactGeoJSON(compact) as unknown as { type: string; keys?: unknown; shared?: unknown; features: { properties: Record<string, unknown>; geometry: unknown }[] }
  assert.deepEqual(out.features[0], { type: "Feature", properties: { property: "Serial", category: "Cultural", danger: true, name: "North", ref: "9-001", id_no: 9 }, geometry: { type: "Point", coordinates: [1, 2] } })
  assert.deepEqual(out.features[1].properties, { property: "Other", name: "Mine", id_no: 12, extra: 1 })
  assert.deepEqual(out.features[2].properties, { name: "Alone", id_no: 404 })
  assert.ok(out.type === "FeatureCollection" && out.keys === undefined && out.shared === undefined)
  // A plain file comes back as it is; a prototype key is not a group.
  const plain = { type: "FeatureCollection", features: [{ type: "Feature", properties: { a: 1 }, geometry: null }] }
  assert.equal(expandCompactGeoJSON(plain), plain)
  const proto = expandCompactGeoJSON({ type: "FeatureCollection", shared: { by: "k", values: {} }, features: [{ type: "Feature", properties: { k: "constructor" }, geometry: null }] }) as unknown as { features: { properties: Record<string, unknown> }[] }
  assert.deepEqual(proto.features[0].properties, { k: "constructor" })
})

test("new defaults reach a saved list once: added when first seen, never put back after a removal", () => {
  const defaults = ["a", "b", "c"]
  // Nothing saved: the atom's own default applies, every default is seen.
  assert.deepEqual(mergeNewDefaults(null, null, defaults), { list: null, seen: defaults })
  // A list saved before "c" was a default (no record of what was seen): what
  // is missing is added once.
  assert.deepEqual(mergeNewDefaults(["a", "x"], null, defaults), { list: ["a", "x", "b", "c"], seen: defaults })
  // Seen and removed by the user: stays removed.
  assert.deepEqual(mergeNewDefaults(["x"], ["a", "b", "c"], defaults), { list: ["x"], seen: defaults })
  // A default added in a later release.
  assert.deepEqual(mergeNewDefaults(["x"], ["a", "b"], defaults), { list: ["x", "c"], seen: defaults })
  assert.deepEqual(mergeNewDefaults("nonsense", 3, defaults), { list: null, seen: defaults })
})

test("3DBAG LoD2.2: a CityJSON entry drawn in 3D from a GeoJSON source, valid layers", () => {
  const bag = findVectorSource("3dbag-lod22")!
  assert.equal(bag.type, "cityjson")
  assert.equal(sourceKind({ type: "cityjson" }), "vector")
  // 3D whatever the shared choice, unless set flat on its own.
  assert.equal(vectorStyleOf(bag, undefined, { mode: "flat" }).mode, "3d")
  assert.equal(vectorStyleOf(bag, { mode: "flat" }, { mode: "3d" }).mode, "flat")
  const spec = vectorSourceSpec(bag, bag.url)
  assert.equal(spec.type, "geojson")
  const layers = vectorLayerSpecs(bag, vectorStyleOf(bag), "p")
  assert.deepEqual(layers.map((l) => l.type), ["fill-extrusion"])
  assert.equal(layers[0]["source-layer"], undefined)
  assert.equal(layers[0].minzoom, 15)
  assert.deepEqual(validateStyleMin({ version: 8, sources: { s: spec }, layers: layers.map((l) => ({ ...l, source: "s" })) }).map((e) => e.message), [])
})

test("ArcGIS FeatureServer queries (format arcgis): read page after page, bounded", async () => {
  const { fetchArcgisGeoJSON, arcgisPageUrl } = await import("./arcgis-features")
  // The national registers the Library listed until 2026-12-10 (fixtures).
  assert.equal(VECTOR_LIBRARY.filter((s) => s.format === "arcgis").length, 0)
  const registers = RETIRED_HERITAGE_SOURCES.filter((s) => s.type === "geojson" && s.format === "arcgis")
  assert.equal(registers.length, 8)
  for (const r of registers) {
    assert.ok(Array.isArray(r.bounds) && r.bounds.length === 4, r.id)
    assert.ok(r.licenseName && r.attribution && r.sample, r.id)
    assert.match(r.url, /\/FeatureServer\/\d+\/query\?.*f=geojson/, r.id)
    assert.match(r.url, /outSR=4326/, r.id)
  }
  assert.equal(new URL(arcgisPageUrl(registers[0].url, 4000)).searchParams.get("resultOffset"), "4000")
  // Three pages: two full ones flagged as truncated, then the rest.
  const asked: string[] = []
  const page = (n: number, more: boolean) => ({ type: "FeatureCollection", properties: more ? { exceededTransferLimit: true } : {}, features: Array.from({ length: n }, (_, i) => ({ type: "Feature", properties: { i }, geometry: { type: "Point", coordinates: [0, 0] } })) })
  const pages = [page(2000, true), page(2000, true), page(991, false)]
  const fc = await fetchArcgisGeoJSON(registers[0].url, { fetchFn: async (u) => { asked.push(u); const p = pages[asked.length - 1]; return { ok: true, status: 200, json: async () => p } } })
  assert.equal(fc.features.length, 4991)
  assert.deepEqual(asked.map((u) => new URL(u).searchParams.get("resultOffset")), [null, "2000", "4000"])
  // maxPages stops a register larger than wanted; an ArcGIS error is an error.
  const capped = await fetchArcgisGeoJSON(registers[0].url, { maxPages: 2, fetchFn: async () => ({ ok: true, status: 200, json: async () => page(2000, true) }) })
  assert.equal(capped.features.length, 4000)
  await assert.rejects(fetchArcgisGeoJSON(registers[0].url, { fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ error: { message: "Invalid query" } }) }) }), /Invalid query/)
})

test("vector overlays: default order, saved order, drag moves, map stacking", () => {
  const ids = ["overture-buildings", "vida-open-buildings", "osm-buildings-openfreemap", "osm-liberty-lines-labels", "hwai-heritage-osm", "hwai-heritage-wikidata", "hwai-heritage-inventories", "unesco-world-heritage", "unesco-world-heritage-components"]
  const listed = ids.map((id) => findVectorSource(id)!)
  const mine = { ...overture, id: "custom-vector-1", section: "custom" as const, libraryGroup: undefined }
  // Buildings on top, then labels, UNESCO, Heritage Watch AI (Wikidata,
  // OSM, inventories), land cover, the other Library overlays by theme,
  // your own last.
  const others = ["eaws-avalanche-danger", "hwai-heritage-osm-condition", "urbs-onb-lod22", "overture-land-cover"].map((id) => findVectorSource(id)!)
  assert.deepEqual(orderVectorSources([mine, ...others, ...listed]).map((s) => s.id), [
    "overture-buildings", "vida-open-buildings", "osm-buildings-openfreemap", "osm-liberty-lines-labels",
    "unesco-world-heritage", "unesco-world-heritage-components", "hwai-heritage-wikidata", "hwai-heritage-osm", "hwai-heritage-inventories",
    "overture-land-cover", "urbs-onb-lod22", "hwai-heritage-osm-condition", "eaws-avalanche-danger", "custom-vector-1",
  ])
  // Avalanche danger, Urbs and OSM destroyed are not in the default list.
  const defaults = /VECTOR_LIBRARY_DEFAULT_IDS = \[([^\]]*)\]/.exec(readFileSync(join(process.cwd(), "lib", "settings-atoms.ts"), "utf8"))![1]
  for (const id of ["eaws-avalanche-danger", "urbs-onb-lod22", "hwai-heritage-osm-condition"]) assert.ok(!defaults.includes(`"${id}"`), `${id}: not a default`)
  // A saved order first, the rest after in the default order.
  assert.deepEqual(orderVectorSources(listed, ["vida-open-buildings", "unesco-world-heritage"]).map((s) => s.id).slice(0, 3), ["vida-open-buildings", "unesco-world-heritage", "overture-buildings"])
  assert.deepEqual(moveInOrder(["a", "b", "c"], "c", "a", false), ["c", "a", "b"])
  assert.deepEqual(moveInOrder(["a", "b", "c"], "a", "c", true), ["b", "c", "a"])
  assert.deepEqual(moveInOrder(["a", "b"], "x", "a", false), ["a", "b"])
  // Ids that prefix one another: the longest wins.
  const two = ["unesco-world-heritage", "unesco-world-heritage-components"]
  assert.equal(vectorOverlayOfLayer("vector-overlay-unesco-world-heritage-components-circle", two), "unesco-world-heritage-components")
  assert.equal(vectorOverlayOfLayer("vector-overlay-unesco-world-heritage-circle", two), "unesco-world-heritage")
  assert.equal(vectorOverlayOfLayer("hillshade", two), undefined)
  // Bottom first: the list's last overlay, then the first; null once in place.
  const order = ["background", "vector-overlay-unesco-world-heritage-circle", "vector-overlay-unesco-world-heritage-components-fill", "vector-overlay-unesco-world-heritage-components-line", "slot-vector-overlays"]
  assert.deepEqual(vectorStackMoves(order, two), ["vector-overlay-unesco-world-heritage-components-fill", "vector-overlay-unesco-world-heritage-components-line", "vector-overlay-unesco-world-heritage-circle"])
  assert.equal(vectorStackMoves(order, [...two].reverse()), null)
})

test("Overture's archive is read from the bucket when the host answers Gone", async () => {
  const { overtureMirrorIfGone, OVERTURE_TILE_MIRROR, resetVectorResolvers: reset } = await import("./vector-sources.ts")
  const host = "https://tiles.overturemaps.org/2026-12-16.0/buildings.pmtiles"
  const by = (gone: boolean, mirrorOk: boolean) => (async (x: string) => ({ ok: String(x).startsWith("https://tiles.") ? !gone : mirrorOk })) as unknown as typeof fetch
  reset(); assert.equal(await overtureMirrorIfGone(host, by(false, true)), host)
  reset(); assert.equal(await overtureMirrorIfGone(host, by(true, true)), OVERTURE_TILE_MIRROR + "2026-12-16.0/buildings.pmtiles")
  reset(); assert.equal(await overtureMirrorIfGone(host, by(true, false)), host)
  reset(); assert.equal(await overtureMirrorIfGone(host, (async () => { throw new Error("offline") }) as unknown as typeof fetch), host)
  reset(); assert.equal(await overtureMirrorIfGone("https://example.org/a.pmtiles", by(true, true)), "https://example.org/a.pmtiles")
})
