import type { AppState } from "@/lib/app-state"
import type React from "react"
import { useCallback, useEffect, useState } from "react"
import { useAtom } from "jotai"
import { atomWithStorage } from "jotai/utils"
import { SquareArrowOutUpRight, ChevronDown, Plus, X } from "lucide-react"
import { cn } from "@/lib/utils"
import { track } from "@/lib/analytics"
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogClose } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { MapRef } from "react-map-gl/maplibre"

export type OpenInContext = {
  lat: number
  lng: number
  zoom: number
  /** Compass heading, degrees clockwise from north, already normalised to
   *  0-360 (maplibre's own bearing is signed). */
  bearing: number
  /** Degrees from nadir: 0 looks straight down, 60 is a strong oblique - the
   *  same convention maplibre uses. */
  pitch: number
  bounds: { west: number; south: number; east: number; north: number } | null
}

type OpenInDestination = {
  id: string
  label: string
  buildUrl: (ctx: OpenInContext) => string | null
  /** True only for user-added entries (customOpenInDestinationsAtom) — gates
   *  the delete icon in the dropdown row; the built-in destinations below
   *  aren't removable. */
  isCustom?: boolean
  /** Its heading in the menu; a destination of your own has "Yours". */
  group?: OpenInGroup
  /** Where the destination has data. Outside it the row is greyed out
   *  and, when it is the remembered choice, the main button shows
   *  `unavailableHint` as its tooltip and does
   *  nothing, rather than opening a viewer on an empty map. */
  isAvailable?: (ctx: OpenInContext) => boolean
  unavailableHint?: string
}

// Viewport-aware "open the same spot in another historical-imagery viewer"
// launcher — URL templates adapted from Iconem's own historical-satellite
// LinksSection reference component (Google Earth Web, ESRI Wayback, BBBike
// MapCompare) plus two more Iconem tools (historical-satellite.iconem.com,
// search-eo-imagery.iconem.com), both using a #zoom/lat/lng fragment.
// Qiusheng Wu's Timelapse tool was dropped per request. Single-select only
// (not a multi-select "open several at once") — most browsers' popup
// blockers only reliably allow ONE window.open() per direct user gesture;
// looping over several synchronously still got silently blocked for every
// call after the first in practice.
/** The menu's headings, in order. */
type OpenInGroup = "historical" | "3d" | "street" | "other" | "yours"
const OPEN_IN_GROUPS: { key: OpenInGroup; title: string }[] = [
  { key: "historical", title: "Historical imagery" },
  { key: "3d", title: "3D view" },
  { key: "street", title: "Street level, 360°" },
  { key: "other", title: "Other maps" },
  { key: "yours", title: "Yours" },
]

export const OPEN_IN_DESTINATIONS: OpenInDestination[] = [
  // Iconem River-REM (rem.prod.heritagewatch.ai) was the first entry until
  // 2026-12-04: the app computes REMs itself now (appMode=rem), so the link
  // out went the way of the older historical imagery viewers.
  {
    id: "iconem-search-eo",
    group: "historical",
    label: "Iconem Search-EO",
    buildUrl: ({ lat, lng, zoom }) => `https://search-eo-imagery.iconem.com/#${Math.round(zoom)}/${lat}/${lng}`,
  },
  {
    id: "esri-wayback",
    group: "historical",
    label: "ESRI Wayback Machine",
    // No `&active=<release>`: Wayback opens on its own latest release when
    // none is named, and resolving "the latest release HERE" cost a walk of
    // every release's tilemap at this location - dozens of requests, fired on
    // every pan, to pre-fill a link that is identical without them.
    buildUrl: ({ lat, lng, zoom }) =>
      `https://livingatlas.arcgis.com/wayback/#mapCenter=${lng}%2C${lat}%2C${Math.round(zoom)}&mode=explore`,
  },
  {
    id: "google-maps-3d",
    group: "3d",
    label: "Google Maps 3D",
    // Same opaque-altitude style as Google Earth Web above, applied to Maps'
    // own `@lat,lng,{altitude}a,{fov}y,{tilt}t/data=!3m1!1e3` 3D-mode URL
    // shape (reverse-engineered from a real "toggle 3D" session — the `y`
    // field stayed fixed at 35 across every capture, so it's hardcoded here
    // too rather than derived). `!3m1!1e3` is what actually selects the 3D
    // globe layer; `entry=ttu` matches real Maps-UI-originated links.
    buildUrl: ({ lat, lng, zoom }) => {
      const altitude = ((38000 * 4096) / Math.pow(2, zoom)) * Math.cos((lat * Math.PI) / 180)
      return `https://www.google.com/maps/@${lat},${lng},${altitude}a,35y,45t/data=!3m1!1e3?entry=ttu`
    },
  },
  {
    id: "google-earth-web",
    group: "historical",
    label: "Google Earth Historical (web)",
    // The `data=` payload is opaque protobuf, reverse-engineered from a
    // real Google Earth Web session rather than derived — captured
    // directly off a live "2D + Historical layer on" URL, tilt (`t`) fixed
    // at 0 for the top-down 2D framing.
    buildUrl: ({ lat, lng, zoom }) => {
      const altitude = ((38000 * 4096) / Math.pow(2, zoom)) * Math.cos((lat * Math.PI) / 180)
      return `https://earth.google.com/web/@${lat},${lng},0a,${altitude}d,35y,0h,0t,0r/data=CgwqBggBEgAYAUICCAE6AwoBMEICCABKDQj___________8BEAA`
    },
  },
  {
    id: "google-earth-web-3d",
    group: "3d",
    label: "Google Earth 3D (web)",
    // Same altitude formula as the Historical destination above; a
    // different (shorter) `data=` payload — the Historical-layer flag isn't
    // set in this one — and tilt (`t`) fixed at 60 for a 3D-oblique framing.
    buildUrl: ({ lat, lng, zoom }) => {
      const altitude = ((38000 * 4096) / Math.pow(2, zoom)) * Math.cos((lat * Math.PI) / 180)
      return `https://earth.google.com/web/@${lat},${lng},0a,${altitude}d,35y,0h,60t,0r/data=CgRCAggBOgMKATBCAggASg0I____________ARAA`
    },
  },
  {
    id: "bing-maps-3d",
    group: "3d",
    label: "Bing Maps 3D",
    // `style=3d` is Bing's photogrammetry view - the same mesh the Bing Maps 3D
    // coverage overlay maps. The camera carries over in full rather than
    // dropping in nadir:
    //   eh  camera height above ground, metres. NOT the Google Earth altitude
    //       formula, which is about 10x too high here: reusing it put z16 over
    //       Amiens at 1530 m when the view matches roughly 150 m. Calibrated
    //       against that instead, as ~100x the ground resolution. Bing derives
    //       its own eh from however the camera actually got there, so a link
    //       copied out of Bing will not match this exactly.
    //   dir compass heading, degrees clockwise from north - matches maplibre's
    //       bearing once normalised out of its signed range
    //   pi  tilt, degrees from vertical, matching maplibre's pitch convention
    // Coverage is partial (see the Bing Maps 3D coverage overlay); outside it
    // Bing falls back to plain aerial, where the tilt still applies.
    buildUrl: ({ lat, lng, zoom, bearing, pitch }) => {
      const eh = Math.round((156543.034 * Math.cos((lat * Math.PI) / 180) / Math.pow(2, zoom)) * 100)
      return `https://www.bing.com/maps?cp=${lat}~${lng}&lvl=${zoom.toFixed(1)}&style=3d&eh=${eh}&pi=${pitch.toFixed(2)}&dir=${bearing.toFixed(2)}`
    },
  },
  {
    id: "openstreetmap",
    group: "other",
    label: "OpenStreetMap",
    // openstreetmap.org/#map={zoom}/{lat}/{lon}. Its zoom counts 256 px
    // tiles, one more than maplibre's 512 px zoom for the same view, and is
    // a whole number up to 19 on the standard layer.
    buildUrl: ({ lat, lng, zoom }) =>
      `https://www.openstreetmap.org/#map=${Math.max(0, Math.min(19, Math.round(zoom + 1)))}/${lat.toFixed(5)}/${lng.toFixed(5)}`,
  },
  {
    id: "heritage-map",
    group: "other",
    label: "HW.ai Heritage Map",
    // Iconem / HeritageWatch's Heritage map (Iconem/open-geodata-catalog,
    // tools/): OSM heritage, OSM damage and Wikidata heritage on one MapLibre
    // map. Its state is in the query (nuqs, tools/src/lib/state.ts): `lat`,
    // `lng` and `z`, MapLibre's own zoom, written back with 5 and 2 decimals.
    // Checked on the deployment on 2026-12-04: ?lat=45.4371&lng=12.3326&z=12.5
    // opened with the map's center and zoom at exactly those values. Since
    // 2026-12-06 the link also opens its panels (`open`), colors the sites by
    // source (`color`) and turns on `invBeta`, as the user asked; since
    // 2026-12-07 the panels are search, sources, state, style, map and filters,
    // on a satellite basemap (`basemap`) with named sites only (`named`). Until
    // then this entry opened the TerriaMap at the site's root through Terria's
    // `#start=` init JSON (an extent, Terria has no center and zoom). Since
    // 2026-12-08 the camera's `pitch` and `bearing` go too (the tool reads
    // both, defaulting to 0, and writes them back with 1 decimal, the bearing
    // signed as MapLibre's): only when not 0 at that rounding.
    buildUrl: ({ lat, lng, zoom, bearing, pitch }) => {
      const signedBearing = bearing > 180 ? bearing - 360 : bearing
      const camera = (+signedBearing.toFixed(1) ? `&bearing=${signedBearing.toFixed(1)}` : "") + (+pitch.toFixed(1) ? `&pitch=${pitch.toFixed(1)}` : "")
      return `https://terria-catalog.prod.heritagewatch.ai/tools/heritage-map/?lat=${lat.toFixed(5)}&lng=${lng.toFixed(5)}&z=${zoom.toFixed(2)}${camera}&open=search,sources,state,style,map,filters&color=source&invBeta=true&basemap=satellite&named=true`
    },
  },
  {
    id: "shademap",
    group: "other",
    label: "ShadeMap (sun and shadows)",
    // shademap.app/@{lat},{lng},{zoom}z,{epoch ms}t,{bearing}b,{pitch}p,{mode}m
    // - read from its bundle's URL parser (main-*.js, Nov 2026): the path
    // after "@" split on commas, each field's one-letter suffix sliced off.
    // Mode 0 is plain shadows (1 is sun exposure over a range). The time is
    // now, which is what ShadeMap would pick anyway; it is only there because
    // the bearing and pitch fields come after it.
    buildUrl: ({ lat, lng, zoom, bearing, pitch }) =>
      `https://shademap.app/@${lat.toFixed(5)},${lng.toFixed(5)},${zoom.toFixed(2)}z,${Date.now()}t,${bearing.toFixed(1)}b,${pitch.toFixed(1)}p,0m`,
  },
  // Windy (weather forecast) was a destination here and was removed on
  // 2026-12-09: Zoom Earth below covers live weather and satellite, and the
  // list was getting long. Windy stays documented as a rejected layer source
  // (docs, Snow, Avalanche and Weather).
  {
    id: "zoom-earth",
    group: "other",
    label: "Zoom Earth (live satellite)",
    // zoom.earth/maps/{layer}/#view={lat},{lon},{zoom}z - the hash its own
    // bundle writes (app-pilot.js, Dec 2026: "view="+lat+","+lon+","+zoom+"z").
    // Layers: satellite, satellite-hd, radar, precipitation, wind-speed,
    // temperature... Its globe counts 256 px tiles, so maplibre's zoom + 1.
    // Zoom Earth publishes no API and its tiles are not for reuse, hence a
    // link rather than a Library entry.
    buildUrl: ({ lat, lng, zoom }) =>
      `https://zoom.earth/maps/satellite/#view=${lat.toFixed(4)},${lng.toFixed(4)},${Math.max(1, Math.min(18, zoom + 1)).toFixed(2)}z`,
  },
  // Esri 3D Buildings (Scene Viewer, layer b8fec5af7dfe4866b1b8ac2d2800f282)
  // used to be a destination here and was removed: it is Esri's one global
  // I3S layer of MODELLED buildings (TomTom, Vantor, Community Maps,
  // Overture), not photogrammetry, so as an "open this view somewhere that
  // shows real 3D" link next to Google Earth and Bing Maps 3D it promised
  // something it does not deliver. Esri has no global photorealistic mesh at
  // all. What it does have is ~10 900 per-capture Integrated Mesh services,
  // which is a coverage question rather than a fixed destination - they are
  // the "Esri Integrated Mesh" coverage overlay, and clicking one of those
  // footprints opens that service in Scene Viewer (lib/coverage-overlays.ts).
  {
    id: "mapillary",
    group: "street",
    label: "Mapillary (street level)",
    // mapillary.com/app/?lat=&lng=&z=: the address the web app writes itself.
    // Its zoom is MapLibre's own (512 px tiles).
    buildUrl: ({ lat, lng, zoom }) =>
      `https://www.mapillary.com/app/?lat=${lat.toFixed(6)}&lng=${lng.toFixed(6)}&z=${zoom.toFixed(2)}`,
  },
  {
    id: "panoramax",
    group: "street",
    label: "Panoramax (street level)",
    // The meta-catalog's viewer, which searches every Panoramax instance (IGN,
    // OpenStreetMap France, ...) at once. map={z}/{lat}/{lng}, MapLibre's zoom.
    buildUrl: ({ lat, lng, zoom }) =>
      `https://api.panoramax.xyz/?focus=map&map=${zoom.toFixed(2)}/${lat.toFixed(6)}/${lng.toFixed(6)}`,
  },
  {
    id: "bbbike-mapcompare",
    group: "other",
    label: "BBBike MapCompare",
    buildUrl: ({ lat, lng, zoom }) =>
      `https://mc.bbbike.org/mc/?lon=${lng}&lat=${lat}&zoom=${Math.round(zoom)}&num=4&mt0=mapnik-german&mt1=cyclemap&mt2=bing-hybrid`,
  },
  {
    id: "lidarlens",
    group: "other",
    label: "LiDAR Lens (Britain and Ireland)",
    // Tim Daw's LiDAR Lens (lidarlens.sarsen.org): open-government lidar DTMs
    // of England, Wales, Scotland and Ireland under a movable relief lens.
    // Its hash parser takes the OSM-style #map={z}/{lat}/{lng}; the bounds are
    // the ones its config declares (48.85-61.6 N, 16 W-9 E, out to sea).
    // Its terrain is fixed at build time (a terrarium tile route, served by
    // its own worker, per-country configs): no URL or setting takes another
    // DEM, so it stays greyed out elsewhere. Listed last for that reason.
    buildUrl: ({ lat, lng, zoom }) =>
      `https://lidarlens.sarsen.org/#map=${Math.round(zoom)}/${lat.toFixed(5)}/${lng.toFixed(5)}`,
    isAvailable: ({ lat, lng }) => lat >= 48.85 && lat <= 61.6 && lng >= -16 && lng <= 9,
    unavailableHint: "LiDAR Lens covers Britain and Ireland only",
  },
  // Commented out per request — kept for reference, not shown in the list.
  // {
  //   id: "google-3d-area-explorer",
  //   label: "Google 3D Area Explorer",
  //   // Same permalink already used by the "Google 3D Tiles" terrain source's
  //   // own documentation link (lib/terrain-sources.ts's google3dtiles.link,
  //   // opened via terrain-source-section.tsx's linkCallback/templateLink) —
  //   // a fixed-orbit 3D camera over Google's Photorealistic 3D Tiles at a
  //   // given lat/lng, independent of this app's own terrain/basemap sources.
  //   buildUrl: ({ lat, lng }) =>
  //     `https://goo.gle/3d-area-explorer-admin#camera.orbitType=fixed-orbit&location.coordinates.lat=${lat}&location.coordinates.lng=${lng}`,
  // },
  // {
  //   id: "iconem-historical",
  //   label: "Iconem Historical Satellite",
  //   buildUrl: ({ lat, lng, zoom }) => `https://historical-satellite.iconem.com/#${Math.round(zoom)}/${lat}/${lng}`,
  // },
  // TODO (noted for later, not yet implemented): "open in GeoLibre".
]

const DEFAULT_SELECTED = "google-earth-web"
export const openInSelectedAtom = atomWithStorage<string>("openInSelectedDestination", DEFAULT_SELECTED)

interface CustomOpenInDestination {
  id: string
  name: string
  /** e.g. "https://example.com/#{z}/{x}/{y}" or "https://example.com/?lat={lat}&lng={lng}&zoom={zoom}"
   *  — both placeholder families are supported (see buildCustomUrl below). */
  template: string
}
export const customOpenInDestinationsAtom = atomWithStorage<CustomOpenInDestination[]>("customOpenInDestinations", [])

/** Standard Web Mercator slippy-tile math (the same convention MapLibre/OSM/
 *  Bing all use) — lets a custom template address a specific {z}/{x}/{y}
 *  tile, not just a lat/lng/zoom viewer URL. */
function lngLatToTileXYZ(lng: number, lat: number, zoom: number): { z: number; x: number; y: number } {
  const z = Math.round(zoom)
  const n = 2 ** z
  const x = Math.floor(((lng + 180) / 360) * n)
  const latRad = (lat * Math.PI) / 180
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n)
  return { z, x: Math.max(0, Math.min(n - 1, x)), y: Math.max(0, Math.min(n - 1, y)) }
}

const TEMPLATE_PLACEHOLDER_RE = /\{lat\}|\{lng\}|\{zoom\}|\{z\}|\{x\}|\{y\}/

function buildCustomUrl(template: string, { lat, lng, zoom }: OpenInContext): string {
  const { z, x, y } = lngLatToTileXYZ(lng, lat, zoom)
  return template
    .replace(/\{lat\}/g, String(lat))
    .replace(/\{lng\}/g, String(lng))
    .replace(/\{zoom\}/g, String(zoom))
    .replace(/\{z\}/g, String(z))
    .replace(/\{x\}/g, String(x))
    .replace(/\{y\}/g, String(y))
}

const AddCustomDestinationModal: React.FC<{
  open: boolean
  onOpenChange: (open: boolean) => void
  onAdd: (dest: CustomOpenInDestination) => void
}> = ({ open, onOpenChange, onAdd }) => {
  const [name, setName] = useState("")
  const [template, setTemplate] = useState("")
  const hasPlaceholder = TEMPLATE_PLACEHOLDER_RE.test(template)
  const canAdd = name.trim().length > 0 && hasPlaceholder

  const handleAdd = () => {
    if (!canAdd) return
    onAdd({ id: `custom-${Date.now()}`, name: name.trim(), template: template.trim() })
    setName("")
    setTemplate("")
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Add a custom "Open in…" destination</DialogTitle>
          <DialogDescription>
            A URL template for the current view — either a lat/lng/zoom viewer or a specific tile.
          </DialogDescription>
        </DialogHeader>
        <DialogClose className="absolute top-4 right-4 cursor-pointer rounded-sm opacity-70 transition-opacity hover:opacity-100">✕</DialogClose>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="custom-open-in-name">Name *</Label>
            <Input id="custom-open-in-name" type="text" placeholder="My Viewer" value={name} onChange={(e) => setName(e.target.value)} className="cursor-text" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="custom-open-in-template">URL template *</Label>
            <Input
              id="custom-open-in-template"
              type="text"
              placeholder="https://example.com/#{z}/{x}/{y}"
              value={template}
              onChange={(e) => setTemplate(e.target.value)}
              className="cursor-text font-mono text-xs"
            />
            <p className="text-xs text-muted-foreground">
              Supports <code>{"{z}/{x}/{y}"}</code> (standard slippy-tile coordinates, derived from the current
              view) or <code>{"{lat}/{lng}/{zoom}"}</code> — at least one placeholder is required.
            </p>
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} className="cursor-pointer">Cancel</Button>
          <Button onClick={handleAdd} disabled={!canAdd} className="cursor-pointer">Add</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export const OpenInLinksButton: React.FC<{
  state: AppState
  mapRef: React.RefObject<MapRef | null>
  /** e.g. "w-full" when this is the only control on its row (sidebar usage)
   *  instead of paired against a Label in a justify-between row (its
   *  original, narrower, timeline-footer usage). */
  className?: string
}> = ({ state, mapRef, className }) => {
  const [selectedId, setSelectedId] = useAtom(openInSelectedAtom)
  const [customDestinations, setCustomDestinations] = useAtom(customOpenInDestinationsAtom)
  // Controlled (not left to the menu's own default close-on-select) — the
  // popup should close as soon as a destination is picked, not linger while
  // window.open() spins up the new tab.
  const [menuOpen, setMenuOpen] = useState(false)
  const [addModalOpen, setAddModalOpen] = useState(false)

  // User-added entries slot in after the built-ins — same lookup-by-id shape
  // (buildUrl) as the built-ins, so every existing selectAndOpen/handleOpen/
  // buttonLabel codepath below works on either kind with no branching.
  const allDestinations: OpenInDestination[] = [
    ...OPEN_IN_DESTINATIONS,
    ...customDestinations.map((c): OpenInDestination => ({
      id: c.id,
      label: c.name,
      buildUrl: (ctx) => buildCustomUrl(c.template, ctx),
      isCustom: true,
      group: "yours",
    })),
  ]

  // A destination that no longer exists stays in localStorage forever - the
  // button would then show the first built-in's label and do nothing when
  // clicked. Happens to anyone who had picked "Esri 3D Buildings" before it
  // was removed, and to anyone importing a project that named one.
  useEffect(() => {
    if (!allDestinations.some((d) => d.id === selectedId)) setSelectedId(DEFAULT_SELECTED)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, customDestinations])

  const buildContext = useCallback((): OpenInContext => {
    const bounds = mapRef.current?.getMap()?.getBounds()
    return {
      lat: state.lat,
      lng: state.lng,
      zoom: state.zoom,
      bearing: ((state.bearing % 360) + 360) % 360,
      // Past 90 (Settings → Camera → Max pitch) the camera looks up from
      // below its target: no destination takes that, the horizon is sent.
      pitch: Math.min(90, state.pitch ?? 0),
      bounds: bounds ? { west: bounds.getWest(), south: bounds.getSouth(), east: bounds.getEast(), north: bounds.getNorth() } : null,
    }
  }, [mapRef, state.lat, state.lng, state.zoom, state.bearing, state.pitch])

  const openDestination = useCallback((id: string) => {
    const dest = allDestinations.find((d) => d.id === id)
    const ctx = buildContext()
    if (dest?.isAvailable && !dest.isAvailable(ctx)) return
    const url = dest?.buildUrl(ctx)
    if (url) {
      track("actions-open-in", { target: id, custom: !!dest?.isCustom })
      window.open(url, "_blank", "noopener,noreferrer")
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buildContext, customDestinations])

  // Picking a destination from the dropdown both opens it immediately AND
  // remembers it as the default — so next time, just click the main button.
  // Closes the popup FIRST, before window.open() — a new tab stealing focus
  // can otherwise race the popup's own closing animation and leave it stuck
  // open behind the new tab.
  const selectAndOpen = useCallback((id: string) => {
    setSelectedId(id)
    setMenuOpen(false)
    openDestination(id)
  }, [setSelectedId, openDestination])

  // The main button is a real link (a middle click, a long press on a phone
  // and the browser's own link menu work). Its address is the view's at the
  // last render; the view's bounds may have moved since, so it is written
  // again when the pointer comes down on it, before the browser reads it.
  const selectedHref = useCallback((): string | null => {
    const dest = allDestinations.find((d) => d.id === selectedId)
    const ctx = buildContext()
    if (!dest || (dest.isAvailable && !dest.isAvailable(ctx))) return null
    return dest.buildUrl(ctx) ?? null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buildContext, customDestinations, selectedId])
  const refreshHref = useCallback((e: { currentTarget: HTMLAnchorElement }) => {
    const url = selectedHref()
    if (url) e.currentTarget.href = url
  }, [selectedHref])

  const removeCustomDestination = useCallback((id: string) => {
    setCustomDestinations((list) => list.filter((d) => d.id !== id))
    // A removed entry can't stay the remembered default — falls back to the
    // same default the very first visit would have.
    if (selectedId === id) setSelectedId(DEFAULT_SELECTED)
  }, [setCustomDestinations, selectedId, setSelectedId])

  const buttonLabel = allDestinations.find((d) => d.id === selectedId)?.label ?? OPEN_IN_DESTINATIONS[0].label
  // Evaluated at render, from the same state the camera writes, so a
  // region-limited destination greys out as soon as the view leaves it.
  const renderCtx = buildContext()
  const selectedDest = allDestinations.find((d) => d.id === selectedId)
  const selectedUnavailable = !!selectedDest?.isAvailable && !selectedDest.isAvailable(renderCtx)

  return (
    <div className={cn("flex items-stretch rounded-md border border-border/60 overflow-hidden shrink-0", className)}>
      <Tooltip>
        <TooltipTrigger
          render={
            <a
              // No href while the destination does not cover the view: not a
              // link then, and still hovered for the tooltip that says why.
              href={selectedUnavailable ? undefined : selectedHref() ?? undefined}
              target="_blank"
              rel="noopener noreferrer"
              role={selectedUnavailable ? "link" : undefined}
              aria-disabled={selectedUnavailable}
              onPointerDown={refreshHref}
              onContextMenu={refreshHref}
              onClick={(e) => {
                const url = selectedHref()
                if (!url) { e.preventDefault(); return }
                e.currentTarget.href = url
                track("actions-open-in", { target: selectedId, custom: !!selectedDest?.isCustom })
              }}
              className="cursor-pointer aria-disabled:cursor-not-allowed aria-disabled:opacity-50 flex flex-1 items-center justify-center gap-1 px-2 py-1.5 text-[11px] font-medium whitespace-nowrap text-muted-foreground hover:bg-accent hover:text-accent-foreground"
            >
              <SquareArrowOutUpRight className="h-3 w-3 shrink-0" />
              <span>Open in {buttonLabel}</span>
            </a>
          }
        />
        <TooltipContent><p>{selectedUnavailable ? selectedDest?.unavailableHint : `Open in ${buttonLabel}`}</p></TooltipContent>
      </Tooltip>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              className={cn(
                // No explicit height class here deliberately — the wrapper's
                // own height is content-driven (not an explicit px/rem
                // value), so a child's "height: 100%" (h-full) can't resolve
                // against it and silently falls back to auto (a classic CSS
                // percentage-height footgun), leaving this button shorter
                // than its sibling and the hover background clipped to just
                // the icon. Omitting it lets the wrapper's own
                // items-stretch do its job instead, sizing this button to
                // match the row's actual height.
                "cursor-pointer flex items-center px-1 py-0.5 rounded-r-md text-muted-foreground border-l border-border/60",
                "hover:bg-accent hover:text-accent-foreground data-popup-open:bg-accent data-popup-open:text-accent-foreground",
              )}
              aria-label="Choose destination"
            >
              <ChevronDown className="h-3 w-3" />
            </button>
          }
        />
        <DropdownMenuContent align="end" className="w-72">
          <DropdownMenuRadioGroup value={selectedId} onValueChange={selectAndOpen}>
            {OPEN_IN_GROUPS.map((g) => ({ ...g, rows: allDestinations.filter((d) => (d.group ?? "other") === g.key) })).filter((g) => g.rows.length > 0).map((g) => (
            <DropdownMenuGroup key={g.key}>
            <DropdownMenuLabel className="text-[11px] font-semibold text-muted-foreground">{g.title}</DropdownMenuLabel>
            {g.rows.map((dest) => (
              <DropdownMenuRadioItem
                key={dest.id}
                value={dest.id}
                disabled={!!dest.isAvailable && !dest.isAvailable(renderCtx)}
              >
                <span className="flex-1 truncate">{dest.label}</span>
                {dest.isCustom && (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          aria-label={`Remove ${dest.label}`}
                          onClick={(e) => { e.stopPropagation(); removeCustomDestination(dest.id) }}
                          onPointerDown={(e) => e.stopPropagation()}
                          className="cursor-pointer shrink-0 rounded p-0.5 text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      }
                    />
                    <TooltipContent><p>Remove {dest.label}</p></TooltipContent>
                  </Tooltip>
                )}
              </DropdownMenuRadioItem>
            ))}
            </DropdownMenuGroup>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => { setMenuOpen(false); setAddModalOpen(true) }}
            className="cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            Add custom…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AddCustomDestinationModal
        open={addModalOpen}
        onOpenChange={setAddModalOpen}
        onAdd={(dest) => {
          setCustomDestinations((list) => [...list, dest])
          selectAndOpen(dest.id)
        }}
      />
    </div>
  )
}
