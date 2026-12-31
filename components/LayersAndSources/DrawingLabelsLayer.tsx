import type React from "react"
import { useMemo } from "react"
import { Source, Layer } from "react-map-gl/maplibre"
import type { FeatureCollection } from "geojson"
import { useAtomValue } from "jotai"
import { drawingFeaturesAtom, drawingLayersAtom, drawingsOpacityAtom, drawingsVisibleAtom } from "@/components/TerrainControlPanel/TerraDrawSystem"
import { drawingLabelPoints } from "@/lib/drawing-labels"

const LABELS_ID = "drawing-labels"

/**
 * The labels of the drawing's features, on every view: the text of each
 * feature's `label` property (lib/drawing-labels.ts), beside a point, at
 * the middle of a line, at the centroid of a polygon. Labels that would
 * overlap are dropped by the map. They follow the Drawings panel's show
 * checkbox and opacity, and each layer's own checkbox. Nothing is added
 * while no feature has a label.
 */
export const DrawingLabelsLayer: React.FC<{ theme: "light" | "dark" }> = ({ theme }) => {
  const features = useAtomValue(drawingFeaturesAtom)
  const layers = useAtomValue(drawingLayersAtom)
  const visible = useAtomValue(drawingsVisibleAtom)
  const opacity = useAtomValue(drawingsOpacityAtom)
  const data = useMemo<FeatureCollection>(() => ({
    type: "FeatureCollection",
    features: drawingLabelPoints(features, new Set(layers.filter((l) => l.hidden).map((l) => l.id))),
  }), [features, layers])
  if (!visible || !data.features.length) return null
  const paint = {
    "text-color": theme === "light" ? "#111111" : "#ffffff",
    "text-halo-color": theme === "light" ? "#ffffff" : "#000000",
    "text-halo-width": 1.5,
    "text-opacity": opacity,
  }
  const layout = { "text-field": ["get", "label"] as never, "text-font": ["Noto Sans Bold"], "text-size": 12, "text-max-width": 12, "text-padding": 3 }
  // Two layers: the anchor of a label cannot depend on the feature. Beside
  // a point (the first side that is free), on the middle of a line or a polygon.
  return (
    <Source id={LABELS_ID} type="geojson" data={data}>
      <Layer id={`${LABELS_ID}-shapes`} type="symbol" filter={["!=", ["get", "kind"], "point"]} layout={layout} paint={paint} />
      <Layer id={`${LABELS_ID}-points`} type="symbol" filter={["==", ["get", "kind"], "point"]}
        layout={{ ...layout, "text-variable-anchor": ["top", "bottom", "left", "right"], "text-radial-offset": 0.7 }} paint={paint} />
    </Source>
  )
}
