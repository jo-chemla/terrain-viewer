// The footprints of the historical catalog items the timeline found for
// the view (lib/timeline-catalogs.ts, catalogFootprintsAtom), as faint
// outlines in each catalog's colour, when the picker's "Footprints on the
// map" is on. Drawn on every view. The fill layer stays for hit-testing
// (CoverageOverlayLayer lists and clicks these like the coverage overlays).
import type React from "react"
import { Source, Layer } from "react-map-gl/maplibre"
import { useAtomValue } from "jotai"
import { catalogFootprintsAtom } from "@/lib/timeline-catalogs"
import { LAYER_SLOTS } from "./MapLayers"
import { coverageVisibleAtom, coverageOutlineOnlyAtom, coverageFootprintsDrawnAtom } from "@/lib/settings-atoms"

export const CATALOG_FOOTPRINTS_FILL_ID = "catalog-footprints-fill"

export const CatalogFootprintsLayer: React.FC = () => {
  const fc = useAtomValue(catalogFootprintsAtom)
  const visible = useAtomValue(coverageVisibleAtom)
  const outlineOnly = useAtomValue(coverageOutlineOnlyAtom)
  // Footprints switch off: drawn at zero opacity (CoverageOverlayLayer
  // takes no hover or click then), the timeline's ticks and lists kept.
  const drawn = useAtomValue(coverageFootprintsDrawnAtom)
  if (!fc || !fc.features.length || !visible) return null
  // Hundreds of footprints can lie over one another (265 Map Warper maps
  // intersect a view of Venice): at 2 % each they hid the map. The fills
  // together stay under about a quarter; each still takes the hover and click.
  const fillOpacity = Math.min(0.02, 0.25 / fc.features.length)
  // The lines too: 491 scene outlines over Palmyra at 35 % painted it green, and thousands still did at 10 %.
  const lineOpacity = Math.max(0.03, Math.min(0.35, 35 / fc.features.length))
  return (
    <Source id="catalog-footprints" type="geojson" data={fc}>
      <Layer id={CATALOG_FOOTPRINTS_FILL_ID} type="fill" beforeId={LAYER_SLOTS.CONTOURS} paint={{ "fill-color": ["get", "color"], "fill-opacity": outlineOnly || !drawn ? 0 : fillOpacity }} />
      <Layer id="catalog-footprints-line" type="line" beforeId={LAYER_SLOTS.CONTOURS} paint={{ "line-color": ["get", "color"], "line-width": outlineOnly ? 2 : 1, "line-opacity": !drawn ? 0 : outlineOnly ? 0.6 : lineOpacity }} />
    </Source>
  )
}
