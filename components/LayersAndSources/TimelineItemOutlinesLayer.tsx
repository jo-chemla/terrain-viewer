// The outlines of the catalog items the historical timeline shows in its
// window (lib/timeline-item-outlines.ts, published by the timeline panel),
// in each catalog's colour, on every view. The item under the pointer on the
// timeline is drawn again on top, thicker and opaque, by a second layer whose
// filter picks its ref: hovering along the axis only changes that filter.
// Line layers only: no fill, so nothing here takes the map's clicks (the
// coverage footprints keep the hover box and the click list).
import type React from "react"
import { Source, Layer } from "react-map-gl/maplibre"
import { useAtomValue } from "jotai"
import { timelineItemOutlinesAtom, timelineHoveredItemAtom } from "@/lib/timeline-item-outlines"
import { LAYER_SLOTS } from "./MapLayers"

export const TimelineItemOutlinesLayer: React.FC = () => {
  const fc = useAtomValue(timelineItemOutlinesAtom)
  const hovered = useAtomValue(timelineHoveredItemAtom)
  if (!fc || !fc.features.length) return null
  return (
    <Source id="timeline-item-outlines" type="geojson" data={fc}>
      <Layer id="timeline-item-outlines-line" type="line" beforeId={LAYER_SLOTS.CONTOURS}
        layout={{ "line-join": "round" }}
        paint={{ "line-color": ["get", "color"], "line-width": 1.5, "line-opacity": hovered ? 0.45 : 0.8 }} />
      {/* A dark casing under the hovered outline so it reads on any imagery. */}
      <Layer id="timeline-item-outlines-hover-casing" type="line" beforeId={LAYER_SLOTS.CONTOURS}
        filter={["==", ["get", "ref"], hovered ?? ""]} layout={{ "line-join": "round" }}
        paint={{ "line-color": "#000000", "line-width": 6, "line-opacity": 0.35 }} />
      <Layer id="timeline-item-outlines-hover" type="line" beforeId={LAYER_SLOTS.CONTOURS}
        filter={["==", ["get", "ref"], hovered ?? ""]} layout={{ "line-join": "round" }}
        paint={{ "line-color": ["get", "color"], "line-width": 3.5, "line-opacity": 1 }} />
    </Source>
  )
}
