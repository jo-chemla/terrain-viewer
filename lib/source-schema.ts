// One schema for every tile source the app lists: the terrain sources (the
// Worldwide Defaults of lib/terrain-sources.ts, the terrain library of
// lib/custom-sources.json, the user's own in Bring Your Own Data) and the
// raster basemaps and overlays (the built-ins of lib/basemap-sources.ts, the
// basemap library, the user's own). A source is the same record wherever it
// is listed; only `section` says where it surfaces.
//
//   SourceEntryBase      the fields every source shares (address, zoom range,
//                        extent, documentation, provenance, library flags)
//   TerrainSourceEntry   + an elevation transport and its decoding knobs
//   RasterSourceEntry    + an imagery transport and its display knobs
//   VectorSourceEntry    + a vector tile transport and what its layers hold
//
// `kind` and `section` are optional on purpose: the lists saved in a
// browser's localStorage (customTerrainSources, customBasemapSources) and the
// library file predate them, and the list an entry sits in already says both
// (sourceKind / sourceSection below fill them in). Ids never change: a shared
// link names a source by id (?terrainSourceA=mapterhorn, ?sourceB=<library id>).
//
// Types only, plus a few pure helpers: lib/terrain-sources.ts imports it by
// type, and stays importable by Node without a bundler (docs/scripts and
// tile-server/build.mjs import it directly).

/** Elevation, imagery, or vector tiles drawn as an overlay. */
export type SourceKind = "terrain" | "raster" | "vector"

/** Where a source surfaces: "defaults" (the Worldwide Defaults / the built-in
 *  basemap picker, shipped with the app), "library" (the Library dialogs,
 *  lib/custom-sources.json), "custom" (the user's own list, Bring Your Own
 *  Data; a library entry keeps its id once added there). */
export type SourceSection = "defaults" | "library" | "custom"

/** The API key a source's tiles need, by the app's setting name (the jotai
 *  atom's storage key, and the tile service's request parameter). A `{API_KEY}`
 *  placeholder in `url` is filled with it; a source is hidden from the
 *  pickers until its key is set. */
export type SourceApiKey = "mapboxKey" | "maptilerKey" | "cesiumIonKey" | "hereKey" | "planetKey" | "meteoFranceKey"

/** A Library entry's catalog search: the STAC preset (an id in
 *  lib/stac-presets.ts's STAC_PRESETS) and the collection to preselect in it.
 *  For an API catalog `collection` is the collection id; for a static one
 *  (OpenTopography, LINZ) it is the absolute URL of the child collection.json,
 *  which is how the search panel identifies those. Omitted, the whole catalog
 *  is searched. An entry carrying it gets a Browse button in the Library;
 *  see LibraryBrowseEntry for the ones that have nothing else. */
export interface LibraryStacLink {
  preset: string
  collection?: string
}

/** The fields every source shares, terrain or raster. */
export interface SourceEntryBase {
  /** Stable id: the URL state (?terrainSourceA=, ?basemapSourceA=) and every
   *  cross-reference (diff operands, linked pairs) name a source by it. */
  id: string
  name: string
  /** Compact label (a map pill, a capture-date chip); derived from `name`
   *  when absent (terrainShortLabel). */
  shortName?: string
  kind?: SourceKind
  section?: SourceSection
  /** Position within its section, lowest first; list order when absent. */
  order?: number
  /** The address: a tile template with {z}/{x}/{y} (or {bbox-epsg-3857}), a
   *  COG / VRT / TileJSON / annotation URL, one of the app's prefixes
   *  (pmtiles://, epsg3395://, epsg4326://, gem15://...), or, for type "cog-local" /
   *  "image-local", a `local://<id>` placeholder (lib/local-file-store.ts):
   *  the File itself only lives in this session. */
  url: string
  /** The key `url`'s {API_KEY} placeholder needs, if any. */
  apiKey?: SourceApiKey
  /** Lowest zoom to REQUEST TILES at, deliberately not a camera constraint
   *  (see the onZoomRangeChange comment in MapSources.tsx). */
  minzoom?: number
  /** Deepest native zoom: overrides the auto-detected (COG header, VRT index)
   *  or fallback range; MapLibre overzooms past it. */
  maxzoom?: number
  /** Tile size in pixels of a tiled source (default 256). A raster entry's
   *  is honored for a "tms" template of 512 px tiles only (rasterTileSize). */
  tileSize?: number
  /** [west, south, east, north] in degrees: Fit to bounds, the coverage
   *  footprints, the Library's scope sections, the camera fence. */
  bounds?: [west: number, south: number, east: number, north: number]
  description?: string
  /** Human landing page for the dataset (product page, catalog record,
   *  viewer), ideally stating the licence. */
  infoUrl?: string
  /** The credit line to publish with a picture of this source, as the
   *  provider words it; where it publishes no wording, the owner's name. The
   *  docs' Attribution page lists it (lib/attribution-list.ts), and a library
   *  entry without one fails lib/attribution-list.test.ts. A difference of
   *  two sources carries none: its credit is its operands'. */
  attribution?: string
  /** The credit's map line, when `attribution` is long: agency short name
   *  and licence code ("MARI-GISLAB (Tulane), CC BY-NC-SA"). Entries of one
   *  publisher share it, so the map's attribution shows it once; the full
   *  `attribution` stays in Source Info (lib/source-credit.ts). */
  shortAttribution?: string
  /** What the person publishing still has to add to `attribution`: the year
   *  of the image, the providers named on screen. Without an `attribution`,
   *  where the credit is found (a catalog whose items each have their own). */
  attributionNote?: string
  licenseName?: string
  licenseUrl?: string
  /** The recommended citation, as the publisher asks for it (a dataset
   *  record or the paper describing it), ending with its DOI link. Only for
   *  a source with a published dataset DOI or paper. */
  citation?: string
  /** The DOI of `citation`, bare ("10.5281/zenodo.7254221"): linked as
   *  https://doi.org/<doi> (doiUrl). */
  doi?: string
  /** Native ground resolution in metres (finest, for a mixed product). */
  resolutionM?: number
  /** Whether "Load Sample Sources" includes this entry (default true). false
   *  for project-specific datasets that should not clutter everyone's list;
   *  a shared link still loads them by id. */
  loadWithSamples?: boolean
  /** Extra words the Library's search matches, space-separated. */
  keywords?: string
  /** Always read this COG / VRT through titiler, ignoring the global
   *  in-browser-vs-titiler switch (a non-EPSG:3857 file, a host without CORS). */
  cogViaTitiler?: boolean
  /** Library entries only: a catalog search for the same data, offered by a
   *  Browse button beside Add. */
  stac?: LibraryStacLink
  /** Library entries only: a thematic group (a key of LIBRARY_GROUPS in
   *  lib/library-groups.ts, e.g. "relief") that lists the entry in its own
   *  section of the Library dialog instead of the scope sections. A key the
   *  registry does not know still gets a section, titled by the key. */
  libraryGroup?: string
}

/** How an elevation source's tiles are read (lib/terrain-tile-spec.ts). */
export type TerrainTransport =
  | "cog" | "cog-local" | "terrainrgb" | "terrarium" | "vrt" | "stac" | "mosaicjson"
  | "wms-raw" | "tilejson" | "dem-diff" | "lerc" | "quantized-mesh"

/** An elevation source. */
export interface TerrainSourceEntry extends SourceEntryBase {
  kind?: "terrain"
  type: TerrainTransport
  /** Vertical datum. Omitted means orthometric (above the geoid, "above sea
   *  level"), which almost every source is; an ellipsoidal one reads tens of
   *  metres high (about +49 m in the Alps). */
  datum?: "ellipsoidal"
  /** type "dem-diff" only: the two terrain source ids (built-in or custom, not
   *  another difference) whose per-tile difference this source is - the
   *  minuend (DSM) minus the subtrahend (DTM). `url` is a synthetic
   *  "diff://<a>-<b>" tag. See lib/demdiff-protocol.ts. */
  diffMinuendId?: string
  diffSubtrahendId?: string
  /** type "dem-diff": metres added to every difference (co-registration). */
  diffOffsetM?: number
  /** Fallback raster-dem encoding used only when a 'tilejson' source's
   *  manifest omits its own "encoding" field. */
  encoding?: "terrarium" | "mapbox"
  /** Paired basemap id, auto-selected with this source (either side of the
   *  pair may carry the link, see RasterSourceEntry.linkedTerrainId). */
  linkedBasemapId?: string
  /** Out-of-coverage handling in metres: at or below `nodataFloor` (and any
   *  non-finite sample) is a hole, filled with `nodataFill`. Honoured by the
   *  types decoded in the browser (supportsNodataControls in lib/nodata.ts). */
  nodataFloor?: number
  nodataFill?: number
  /** Custom RGB packing for a tiled raster-dem source that is neither
   *  Terrarium nor Terrain-RGB (MapLibre's `encoding: "custom"`):
   *  elevation = R*redFactor + G*greenFactor + B*blueFactor - baseShift.
   *  Any one set switches the source to custom encoding; the rest fall back
   *  to Terrain-RGB's (resolveCustomEncoding). */
  redFactor?: number
  greenFactor?: number
  blueFactor?: number
  baseShift?: number
  /** titiler's `nodata=` override for a 'cog' or 'vrt' source read through it
   *  (defaults 0 for COG, -999 for VRT). */
  titilerNodata?: number
  /** Finest grid the agency advertises for bulk download, when finer than
   *  what its live API serves. */
  bulkResolutionM?: number
}

/** How an imagery source's tiles are read (lib/source-builder.ts). */
export type RasterTransport = "cog" | "cog-local" | "tms" | "wms" | "wmts" | "tilejson" | "image" | "image-local" | "iiif"

/** A basemap or an overlay. */
export interface RasterSourceEntry extends SourceEntryBase {
  kind?: "raster"
  /** "image" / "image-local": a picture placed from its four corners (Tools >
   *  Image Georeferencer). "iiif": a georeferenced IIIF map drawn from its
   *  Georeference Annotation (Allmaps; `url` is the annotation). */
  type: RasterTransport
  /** 'overlay' stacks over the active basemap and is multi-selectable;
   *  'basemap' (the default) replaces it. */
  role?: "basemap" | "overlay"
  /** Where an overlay sits: under the relief layers (default), above the
   *  colour relief but under hillshade ("relief"), or above every terrain
   *  layer ("top"). See OverlayBasemapLayers. */
  stack?: "under" | "relief" | "top"
  /** 'tms' for bottom-left-origin tile grids (MapLibre's raster `scheme`). */
  scheme?: "xyz" | "tms"
  /** 0-100 (default 100). */
  opacity?: number
  /** A class raster read through titiler with nearest neighbour. */
  categorical?: boolean
  /** A scanned map sheet: the paper removal applies (lib/unpaper-protocol.ts). */
  oldMap?: boolean
  /** "image" / "image-local": the corners in lng/lat, MapLibre image-source
   *  order (top-left, top-right, bottom-right, bottom-left). */
  coordinates?: [[number, number], [number, number], [number, number], [number, number]]
  /** "image" / "image-local": what produced the corners. */
  georef?: { gcps: string; type: string; width: number; height: number }
  /** The provider authorizes the app's own sites by domain (Stadia Maps):
   *  the tiles answer 401 anywhere else (QGIS, the tile service, another
   *  site), so neither offers it. */
  domainLocked?: boolean
  /** Paired terrain id (see TerrainSourceEntry.linkedBasemapId). */
  linkedTerrainId?: string
  /** Registered by a timeline catalog pick, not by the user: listed on the
   *  map and the timeline, not among the user's own sources until kept. */
  transient?: boolean
  /** When the imagery was captured, "YYYY-MM-DD": read from the file's
   *  header or its STAC item when the source is added (lib/capture-date.ts),
   *  or set by hand in its dialog. A dated source of the user's gets its
   *  own tick on the historical timeline. */
  captureDate?: string
  /** When the source's metadata says more than the day (a STAC item): the
   *  acquisition time (epoch ms, when its datetime has a time of day) and
   *  the sun then (view:sun_azimuth, view:sun_elevation). The shadow removal
   *  takes its sun from them (lib/capture-date.ts, captureSunFromStac). */
  captureTimeMs?: number
  captureSun?: { azimuthDeg: number; altitudeDeg: number }
  /** The file was asked for its capture date (or the user set or cleared the
   *  field): not read again in the background (lib/use-cog-capture-dates.ts). */
  captureDateRead?: boolean
  /** Set by the user: never removed by an automatic step. */
  locked?: boolean
  /** The catalog picker that produced the entry. */
  provider?: "qms" | "eli" | "allmaps"
  /** type "iiif": drawn from Allmaps' tile server instead of warped in the
   *  browser (shows in tilted and 3D views). */
  allmapsTiles?: boolean
  /** Every pixel with any alpha drawn fully opaque, no-data (alpha 0) left
   *  transparent: for services that bake a partial alpha into every tile
   *  (ArcGIS Online's 8-bit layers, ~50 %). Tiled http(s) and WMS templates
   *  only (lib/tile-transform-protocol.ts). Kept as an alias of alphaMode
   *  "opaque" for records stored before alphaMode. */
  forceOpaque?: boolean
  /** What the tiles' alpha becomes (lib/tile-transform-protocol.ts,
   *  TILE_ALPHA_MODES): "served" (as sent), "opaque" (any alpha to 255, the
   *  same as forceOpaque), "multiply" (dark opaque, light transparent: a grey
   *  render shades the imagery) or "screen" (light opaque, dark transparent).
   *  On a Library entry it is the default; on a user's source, their choice
   *  from the overlay row (it wins over the Library's). Tiled http(s) and WMS
   *  templates only. */
  alphaMode?: "served" | "opaque" | "multiply" | "screen"
  /** 1-3: zoom levels under `minzoom` where a tile is assembled from its
   *  children at `minzoom` (4, 16 or 64 requests, only those inside
   *  `bounds`), so a service with no overview tiles does not vanish when the
   *  view zooms out. Needs `minzoom`; best with `bounds`. */
  underzoom?: number
}

/** How a vector source's tiles are read (lib/vector-sources.ts): a PMTiles
 *  archive (`url` is the archive's https address), an MVT `{z}/{x}/{y}`
 *  template, a TileJSON, a whole MapLibre style whose layers are drawn as
 *  they are ("style": OpenFreeMap's Liberty), or one GeoJSON file of a few
 *  megabytes at most ("geojson": no tiles, the whole file is loaded; a `url`
 *  starting with "/" is a file the app serves itself, under public/). */
/** "cityjson": CityJSON or CityJSONSeq buildings (roofer's LoD2.2 output,
 *  3DBAG), converted in the browser to roof parts with heights
 *  (lib/cityjson.ts) and drawn as a GeoJSON source: one file, a {z}/{x}/{y}
 *  template of CityJSON tiles, or a FlatGeobuf index of CityJSON tiles. */
export type VectorTransport = "pmtiles" | "mvt" | "tilejson" | "style" | "geojson" | "cityjson"

/** One class of a vector source's "color by category". */
export interface VectorCategory {
  label: string
  /** Hex. */
  color: string
  field: string
  value?: string | string[]
  /** The property is a list joined by this separator ("," for Wikidata's
   *  class ids, "Q839954,Q852190"): the feature matches when one of `value`
   *  is an item of the list. */
  separator?: string
}

/** Values fetched at view time and joined to the features by an id: fixed
 *  shapes, a feed that changes (lib/vector-join.ts). */
export interface VectorJoin {
  /** How the file is read. "eaws-ratings": a day's avalanche danger ratings
   *  of avalanche.report's collection of European bulletins, giving each
   *  region `danger` ("1" to "5"), `danger_text`, `danger_high` /
   *  `danger_low`, `danger_am` / `danger_pm`, `valid`, `region`,
   *  `provider`, `bulletin`, `bulletin_data` and, in France, `bera`. */
  feed: "eaws-ratings"
  /** The feed's address. `{date}` is today's date (YYYY-MM-DD, the
   *  browser's day), then the two days before while the file is missing. */
  url: string
  /** The feature property holding the id the feed's rows are keyed by. */
  field: string
  /** A JSON object of id to name, for the card's title. */
  names?: string
  /** "eaws-ratings": the address of a service's full bulletin (CAAML v6
   *  JSON), with `{date}` and `{provider}` (the service's region code). */
  dataUrl?: string
}

/** A link of a feature's card to where the feature comes from. */
export interface VectorPopupLink {
  label: string
  /** The address, with `{field}` placeholders filled from the feature's
   *  properties (each value URL-encoded, a slash kept: OSM's "way/123"). */
  url: string
  /** The property that must hold a value for the link to show (default:
   *  the first placeholder of `url`). */
  field?: string
  /** A regular expression the value must match in full ("Q[0-9]+"): a value
   *  of another shape gives no link. */
  pattern?: string
}

/** What the card of a clicked feature shows (lib/vector-popup.ts). Every
 *  part is optional: without it a card is the feature's name and all its
 *  non-empty properties. */
export interface VectorPopup {
  /** Properties tried in turn for the title (default: name, name_en, label…). */
  title?: string[]
  /** Properties tried in turn for a second line under the title. */
  subtitle?: string[]
  /** The rows shown first, in this order, each with its label. */
  fields?: { field: string; label?: string; suffix?: string
    /** Codes to words: the value (or, with `separator`, each item of the
     *  list it is) is shown as its label here. With `separator`, items
     *  without a label are left out (Wikidata's class ids); without it, a
     *  value without a label shows as it is. */
    values?: Record<string, string>
    separator?: string }[]
  /** Properties never listed (ids already behind a link, internal numbers). */
  hide?: string[]
  /** false: only `fields` are listed, not the feature's other properties. */
  rest?: boolean
  /** A picture: the property holding its address or, with `commons`, a
   *  Wikimedia Commons file name. */
  image?: { field: string; commons?: boolean }
  links?: VectorPopupLink[]
}

/** A vector overlay: footprints (or a styled map) drawn over the terrain
 *  layers. Listed in SAMPLE_VECTOR_SOURCES of lib/custom-sources.json, or
 *  in the user's own list (customVectorSourcesAtom, Bring Your Own Data);
 *  `kind` is required, as no saved list predates it. */
export interface VectorSourceEntry extends SourceEntryBase {
  kind: "vector"
  type: VectorTransport
  /** The address changes with each release and `url` holds a `{release}`
   *  placeholder: "overture" reads the current release id from Overture's
   *  STAC catalog (releases older than about 60 days answer 410 Gone). */
  resolver?: "overture"
  /** The release used when the resolver's request fails. */
  fallbackRelease?: string
  /** The polygon layers to draw (MVT layer names). Not for "style". */
  sourceLayers?: string[]
  /** Layers of building parts, drawn in 3D in place of the buildings that
   *  `hasPartsField` marks as having parts (Overture's building_part). */
  partLayers?: string[]
  hasPartsField?: string
  /** Property holding a height in metres: offers 3D and color by height. */
  heightField?: string
  /** Property holding the base height in metres of a raised part. */
  minHeightField?: string
  /** Property holding a number of floors, for a feature with no height. */
  floorsField?: string
  /** Property holding a roof shape ("gabled", "hipped", "flat"; Overture's
   *  roof_shape, OSM's roof:shape): offers color by roof shape. */
  roofShapeField?: string
  /** Property naming where a feature comes from (OSM, Microsoft, Google):
   *  offers color by source, with `sourceColors` (value to color; a value
   *  not listed takes the single color). */
  sourceField?: string
  sourceColors?: Record<string, string>
  /** Color by category where one property does not say it all: the first
   *  category a feature matches gives its color (a value, one of several, or
   *  with no `value` any non-empty one: OSM's historic=*, a lifecycle
   *  status). A feature matching none takes the single color. Wins over
   *  `sourceField` when both are set. */
  categories?: VectorCategory[]
  /** Values of the day joined to the features by an id. A category or a
   *  card field may then name a joined property ("danger") as if the
   *  features carried it. */
  join?: VectorJoin
  /** What the categories are, for the "Color by" choice and the legend
   *  ("Origin" by default; "Kind", "Condition"). */
  categoryLabel?: string
  /** More archives drawn with this entry, under one switch and one style:
   *  a dataset published as a points archive and a shapes archive. Each
   *  inherits everything it does not state. */
  companions?: Pick<VectorSourceEntry, "url" | "sourceLayers" | "geometries" | "minzoom" | "maxzoom" | "type" | "filter" | "polygonFill">[]
  /** A MapLibre filter expression every layer of the entry adds to its own
   *  (features it rejects are neither drawn nor clickable). */
  filter?: unknown[]
  /** false: polygons are drawn as outlines only, in the fill color. For a
   *  dataset whose polygons run from a house to a whole region, where a fill
   *  would hide the map (the heritage inventories' perimeters). */
  polygonFill?: boolean
  /** Whether footprints get an outline until the user says otherwise
   *  (default true; false for a mosaic of classes, land cover). */
  outline?: boolean
  /** "geojson" only: the file is KML or GPX, converted in the browser
   *  (lib/remote-vector.ts) before it is drawn; or "compact", a GeoJSON
   *  file with short property keys and the values its features share
   *  factored out, put back by expandCompactGeoJSON (lib/vector-sources.ts);
   *  or "arcgis", an ArcGIS FeatureServer `query` address read page after
   *  page as GeoJSON (lib/arcgis-features.ts): give the entry `bounds`. */
  format?: "kml" | "gpx" | "compact" | "arcgis"
  /** "cityjson" only: the EPSG code of the coordinates when the files do
   *  not state it (a tile of Urbs's is Web Mercator, 3857, with no metadata). */
  crs?: number
  /** "cityjson" only: the most tiles drawn at once, nearest the center of
   *  the view first (default 12 for a template, 6 for an index). */
  maxTiles?: number
  /** Where "Zoom to" goes for a worldwide source: a place that shows it well. */
  sample?: { lng: number; lat: number; zoom: number }
  /** The card of a clicked feature. */
  popup?: VectorPopup
  /** "style" only: the layer types of the style to draw (default all but
   *  the background); ["line", "symbol"] makes a roads-and-labels overlay. */
  styleLayerTypes?: ("fill" | "line" | "symbol" | "fill-extrusion" | "raster")[]
  /** The single color a new user sees (hex). */
  color?: string
  /** The point radius a new user sees (pixels at zoom 16, smaller below, see
   *  pointRadiusExpression); default VECTOR_STYLE_DEFAULT's 6. */
  pointRadius?: number
  /** What is drawn of each source layer: polygons (fill, outline), lines
   *  and points (circles). Default polygons only (building footprints); a
   *  source of your own draws all three. */
  geometries?: ("polygon" | "line" | "point")[]
}

/** Any tile source of the terrain and basemap lists. A vector overlay
 *  (VectorSourceEntry) has its own list and lookup, lib/vector-sources.ts. */
export type SourceEntry = TerrainSourceEntry | RasterSourceEntry

/** A Library row with no single mosaic to add, only a STAC collection of
 *  strips or tiles (EarthDEM, ArcticDEM strips...): listed with Browse in
 *  place of Add. Kept in custom-sources.json's own SAMPLE_*_BROWSE_ONLY
 *  lists, away from SAMPLE_TERRAIN_SOURCES, because everything else that
 *  reads the library expects an entry to have a URL to load. */
export interface LibraryBrowseEntry extends Pick<SourceEntryBase, "id" | "name" | "description" | "infoUrl" | "resolutionM" | "bounds" | "loadWithSamples" | "kind" | "libraryGroup" | "citation" | "doi"> {
  stac: LibraryStacLink
}

const VECTOR_ONLY = new Set<string>(["pmtiles", "mvt", "style", "geojson", "cityjson"])
const TERRAIN_ONLY = new Set<string>(["terrainrgb", "terrarium", "vrt", "stac", "mosaicjson", "wms-raw", "dem-diff", "lerc", "quantized-mesh"])

/** An entry's kind: its own field, else read from its transport ("cog",
 *  "cog-local" and "tilejson" exist on several sides, and default to terrain
 *  only when nothing else says; "pmtiles", "mvt" and "style" are vector). */
export function sourceKind(entry: { kind?: SourceKind; type?: string; role?: string }): SourceKind {
  if (entry.kind) return entry.kind
  if (entry.role) return "raster"
  if (entry.type && VECTOR_ONLY.has(entry.type)) return "vector"
  return entry.type && !TERRAIN_ONLY.has(entry.type) && entry.type !== "cog" && entry.type !== "cog-local" && entry.type !== "tilejson" ? "raster" : "terrain"
}

/** An entry's section: its own field, else "custom" (what a saved list holds). */
export function sourceSection(entry: { section?: SourceSection }): SourceSection {
  return entry.section ?? "custom"
}

/** A bare DOI's resolver link ("10.5281/zenodo.7254221" →
 *  "https://doi.org/10.5281/zenodo.7254221"); a value already given as a
 *  doi.org link or with a "doi:" prefix is accepted too. */
export function doiUrl(doi: string): string {
  return `https://doi.org/${bareDoi(doi)}`
}

/** A DOI without its resolver or "doi:" prefix. */
export function bareDoi(doi: string): string {
  return doi.trim().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, "")
}

/** Whether a string is a bare DOI (10.<registrant>/<suffix>). */
export function isDoi(doi: string): boolean {
  return /^10\.\d{4,9}\/\S+$/.test(doi)
}

/** The API keys a caller holds, by setting name. */
export type SourceKeys = Partial<Record<SourceApiKey, string>>

/** The entry's address with its `{API_KEY}` placeholder filled from `keys`
 *  (left empty without the key: the tiles then answer 401, as the picker
 *  hides such a source anyway). Cesium ion's token is not a placeholder: the
 *  quantized-mesh protocol holds it (setCesiumIonToken). */
export function entryUrl(entry: { url: string; apiKey?: SourceApiKey }, keys: SourceKeys = {}): string {
  return entry.apiKey && entry.url.includes("{API_KEY}") ? entry.url.split("{API_KEY}").join(keys[entry.apiKey] ?? "") : entry.url
}

/** Whether the caller holds the key the entry's tiles need (true when it
 *  needs none). The pickers hide a source until this is true. */
export function hasEntryKey(entry: { apiKey?: SourceApiKey }, keys: SourceKeys = {}): boolean {
  return !entry.apiKey || !!keys[entry.apiKey]?.trim()
}

// ── Dated imagery ───────────────────────────────────────────────────────────
// The sources whose tiles depend on a date as well as a place: Esri Wayback,
// NASA HLS, Google Earth historical, Planet's monthly mosaics, EOX's yearly
// Sentinel-2 cloudless, and Bing's one current mosaic with its capture date.
// A RasterSourceEntry has one address; one of these has a catalog of dates
// at a place and an address per date. The registry is lib/dated-imagery.ts.
// The national and regional series (lib/national-historical.ts: an agency's
// flights, Google Earth Timelapse, Planetary Computer's mosaics) are dated
// sources too, one layer per date, in the "library" section
// (lib/national-dated.ts). So are STAC catalogs (OpenAerialMap, Maxar Open
// Data...), their items grouped by day of acquisition, in the "catalog"
// section (lib/stac-dated.ts).

/** A place the catalog is asked about: the view's centre and its zoom. */
export interface DatedImageryPlace { lat: number; lng: number; zoom: number }

/** One date of a dated source: a capture, a release, a month or a year. */
export interface DatedImageryTick {
  dateMs: number
  /** yyyy-mm-dd, yyyy-mm or yyyy, as the timeline and filenames show it. */
  label: string
  /** The source's own handle for that date when the date alone does not
   *  name the tiles (a Wayback release). */
  ref?: unknown
  /** The source's own name for that date when it says more than the label
   *  (a national layer: "Orthofoto 1956-57 (B/W)"). */
  title?: string
}

/** The tiles of one date. */
export interface DatedImageryTiles {
  /** What the map's raster source takes ({z}/{x}/{y}, {quadkey}, or one of
   *  the app's schemes: gehist://, planet://). */
  tiles: string[]
  tileSize: number
  maxzoom: number
  /** Shallowest zoom with tiles, when not 0 (Planetary Computer's mosaics). */
  minzoom?: number
  /** [west, south, east, north]: where the tiles of that date exist. */
  bounds?: [west: number, south: number, east: number, north: number]
  /** A plain https template, when the map's is an app scheme (Planet, for
   *  the GDAL script of an export). */
  urlTemplate?: string
  /** Builds a tile's address where no template fits (Bing's quadkeys). */
  buildTileUrl?: (z: number, x: number, y: number) => string
  /** Bing only: the template with a literal {quadkey} (GDAL's VirtualEarth). */
  quadkeyUrlTemplate?: string
  /** Fetches a tile where the browser's fetch cannot (an app scheme, a key
   *  kept out of the address). */
  fetchTileBlob?: (z: number, x: number, y: number, signal?: AbortSignal) => Promise<Blob>
}

/** A dated imagery source. */
export interface DatedImagerySource extends Pick<SourceEntryBase, "id" | "name" | "shortName" | "description" | "infoUrl" | "apiKey" | "citation" | "doi" | "attributionNote"> {
  kind: "raster"
  /** "defaults": the timeline's own sources (lib/dated-imagery.ts);
   *  "library": the national and regional series, a catalog the timeline
   *  lists per place (lib/national-dated.ts); "catalog": a STAC catalog,
   *  its items grouped by day (lib/stac-dated.ts). */
  section: "defaults" | "library" | "catalog"
  /** What a date is: a capture dated per tile ("capture"), a monthly,
   *  quarterly or yearly mosaic, a flight year or period ("year"), or the
   *  one current mosaic ("current", Bing). */
  granularity: "capture" | "month" | "quarter" | "year" | "current"
  /** false when the dates are a placeholder cadence rather than real
   *  captures (HLS: one tick a month, the mosaic of a 30-day window). */
  realDates: boolean
  /** Offered inside the sidebar's single "Historical Imagery" entry (Bing
   *  is a plain basemap there, but has a pill on the timeline). */
  historicalEntry: boolean
  /** false: never drawn as an overlay, only as a view's basemap (Google
   *  Earth Historical). The timeline refuses an overlay pill dropped on
   *  its ticks and says why. Unset: no objection from the source (the
   *  timeline still swaps in only catalog items, see overlayDropRefusal). */
  overlay?: false
  tileSize: number
  /** Deepest zoom with real tiles: the map overzooms past it, the camera's
   *  ceiling follows it. */
  maxzoom: number
  /** The constant string the map's attribution control shows: react-map-gl
   *  cannot update a source's attribution after it is mounted, so the real
   *  per-place credit is shown by the sidebar's Source Info section. */
  attribution: string
  /** [west, south, east, north]: where the source has any date (a national
   *  series); unset: worldwide. */
  bounds?: [west: number, south: number, east: number, north: number]
  /** The data's licence, when the source states one. */
  licence?: string
  licenceUrl?: string
  /** Filename stem and label of an export. */
  fileStem: string
  exportLabel: string
  /** The dates known without a request (a fixed cadence or list), for the
   *  timeline to show at once. Absent: only listDates knows them. */
  fixedDates?: (keys: SourceKeys) => DatedImageryTick[]
  /** The catalog: every date at a place within [startMs, endMs], oldest first. */
  listDates: (place: DatedImageryPlace, startMs: number, endMs: number, keys: SourceKeys) => Promise<DatedImageryTick[]>
  /** The tiles of a date (a tick, or a date alone with dateMs and no ref);
   *  null when they cannot be named yet (a Wayback date not resolved to a
   *  release, a missing key, no date). `hd`: Google Earth's 512 px tiles. */
  tiles: (tick: Pick<DatedImageryTick, "dateMs" | "ref">, opts?: { keys?: SourceKeys; hd?: boolean }) => DatedImageryTiles | null
}
