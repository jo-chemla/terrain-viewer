import type { AppState, SetAppState } from "@/lib/app-state"
import type React from "react"
import { useCallback } from "react"
import { useAtomValue } from "jotai"
import { customTerrainSourcesAtom } from "@/lib/settings-atoms"
import { findTerrainSource } from "@/lib/terrain-catalog"
import type { MapRef } from "react-map-gl/maplibre"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import { Section, CycleButtonGroup, SegmentedToggle } from "./controls-components"
import { TellsFields } from "./tells-options-section"
import { ColorAlphaSwatch } from "./color-picker"
import { KNOWN_MOUND_SOURCE_IDS } from "@/lib/known-mounds"

/** The Library entry of Walker et al. 2023's Amazonian sites (lib/custom-sources.json). */
const AMAZON_SITES_ID = "amazon-sites-walker2023"

// "hidden" is deliberately NOT an option here — visibility is the topmost
// checkbox below (and the Tells toggle in Visualization Modes), not a style.
const TELLS_STYLE_OPTIONS = [
  { value: "outline", label: "Outline" },
  { value: "byLrm", label: "Color by LRM Relief" },
  { value: "byPlan", label: "Color by Plan Curvature" },
  { value: "byBlobness", label: "Color by Blobness" },
  { value: "byDetHessian", label: "Color by Det-Hessian" },
]
// The scale-space DoG method tags relief, size and roundness, not the three
// veto measures: only Outline and the relief ramp apply to it.
const DOG_STYLE_OPTIONS = [
  { value: "outline", label: "Outline" },
  { value: "byLrm", label: "Color by Height" },
]

// Standalone panel for the experimental archaeological mound detector — split out
// of what's now TerrainAnalysisOptionsSection (which it used to live inside of as
// a sub-mode) since it isn't a terrain-derivative visualization like the others in
// that section, but its own detector with a distinct settings surface (size, veto
// thresholds, resolution, export). Gated behind state.tellsBeta (a nuqs param,
// so a project/embed URL can turn it on directly) — renders nothing at all
// unless that beta flag is on.
export const DetectorMoundsSection: React.FC<{
  state: AppState; setState: SetAppState
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  // Actual tile grid size of the active terrain source (256/512, from its
  // maplibre source config) — used by TellsFields to display an accurate
  // meters-equivalent for the smoothing radius, instead of assuming 256.
  terrainTileSize: number
  // Threaded through to TellsFields' GeoJSON export button, which reads
  // already-loaded vector tiles straight from the live map instance.
  mapRef?: React.RefObject<MapRef | null>
}> = ({ state, setState, isOpen, onOpenChange, terrainTileSize, mapRef }) => {
  // The active terrain source's maxzoom: the detector computes tiles up to
  // tellsSourceMaxzoom(it) (lib/tells-protocol.ts), for the resolution hint.
  const customTerrainSources = useAtomValue(customTerrainSourcesAtom)
  const terrainMaxzoom = findTerrainSource(state.sourceA, customTerrainSources)?.maxzoom
  const dog = state.tellsMethod === "dog"
  const styleOptions = dog ? DOG_STYLE_OPTIONS : TELLS_STYLE_OPTIONS
  // What the map draws (TerrainViewer falls back to Outline the same way).
  const shownStyle = dog && state.tellsStyle !== "byLrm" ? "outline" : state.tellsStyle
  const cycleTellsStyle = useCallback((direction: number) => {
    const keys = styleOptions.map(({ value }) => value)
    const currentIndex = Math.max(0, keys.indexOf(shownStyle))
    const newIndex = (currentIndex + direction + keys.length) % keys.length
    setState({ tellsStyle: keys[newIndex] as AppState["tellsStyle"] })
  }, [styleOptions, shownStyle, setState])

  // "Known mounds": the three filtered heritage overlays (lib/known-mounds.ts)
  // added to or removed from view A's vector overlays (every view's, unless
  // basemaps are set per view), drawn and listed like any other overlay.
  const overlayIds: string[] = state.vectorOverlayIds ?? []
  const knownMoundsOn = KNOWN_MOUND_SOURCE_IDS.every((id) => overlayIds.includes(id))
  const setKnownMounds = (on: boolean) => {
    const rest = overlayIds.filter((id) => !(KNOWN_MOUND_SOURCE_IDS as readonly string[]).includes(id))
    setState({ vectorOverlayIds: on ? [...rest, ...KNOWN_MOUND_SOURCE_IDS] : rest })
  }
  // The Amazon's known sites (Walker et al. 2023, a Library overlay): the
  // reference for candidates over Amazonian earthworks, where the heritage
  // exports hold few mounds.
  const amazonOn = overlayIds.includes(AMAZON_SITES_ID)
  const setAmazon = (on: boolean) => {
    const rest = overlayIds.filter((id) => id !== AMAZON_SITES_ID)
    setState({ vectorOverlayIds: on ? [...rest, AMAZON_SITES_ID] : rest })
  }

  if (!state.tellsBeta) return null

  return (
    <Section id="tour-tells-detector-section" title="Mound Candidates" isOpen={isOpen} onOpenChange={onOpenChange} withSeparator={false}>
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          {/* Pure paint-visibility toggle (tellsMarkersVisible) — deliberately
              independent of showTellsDetector (Visualization Modes' master
              switch, which gates this whole section): unchecking this only
              hides the already-computed markers, it never also collapses
              the section or unchecks the Viz Modes checkbox. */}
          <Checkbox
            id="tells-show-markers"
            checked={state.tellsMarkersVisible}
            onCheckedChange={(checked) => setState({ tellsMarkersVisible: checked === true })}
          />
          <Label htmlFor="tells-show-markers" className="text-sm cursor-pointer">
            Show candidates
          </Label>
        </div>
        <div className="flex items-center gap-2">
          <Checkbox
            id="tells-known-mounds"
            checked={knownMoundsOn}
            onCheckedChange={(checked) => setKnownMounds(checked === true)}
          />
          <Label
            htmlFor="tells-known-mounds"
            className="text-sm cursor-pointer"
            title="Recorded mounds from the Heritage overlays, cut down to tumuli, barrows, tells, kurgans and cairns: Wikidata (yellow), OpenStreetMap (cyan), national inventories (green). The reference the detector was scored against."
          >
            Known mounds
          </Label>
        </div>
        <div className="flex items-center gap-2">
          <Checkbox
            id="tells-amazon-sites"
            checked={amazonOn}
            onCheckedChange={(checked) => setAmazon(checked === true)}
          />
          <Label
            htmlFor="tells-amazon-sites"
            className="text-sm cursor-pointer"
            title="The 2,081 known Amazonian sites of Walker et al. 2023 (PeerJ): earthworks (orange), dark earths (violet), other sites (grey). A reference for candidates over Amazonian earthworks; coordinates are often given to 10 m or 1 km."
          >
            Amazon earthworks
          </Label>
        </div>
        <p className="text-xs text-muted-foreground">
          Reference layers to check candidates against: both are Vector overlays (Heritage group), listed and styled there.
        </p>
        <div className="flex items-center gap-2">
          <Label className="text-sm shrink-0 w-20">Method</Label>
          <SegmentedToggle
            className="flex-1 min-w-0"
            value={dog ? "dog" : "lrm"}
            onChange={(v) => setState({ tellsMethod: v })}
            options={[
              { value: "lrm", label: "LRM + vetoes", tooltip: "One difference of two LRM smoothing levels, maxima merged by Tell Size, then blobness, plan curvature and det-Hessian vetoes" },
              { value: "dog", label: "Scale-space DoG", tooltip: "A ladder of Gaussian blurs in meters from a diameter range: extrema in position and scale, so each candidate has its own size and height" },
            ]}
          />
        </div>
        <p className="text-xs text-muted-foreground">
          {dog
            ? "Experimental blob detector: extrema of a scale-normalized Difference of Gaussians across position and scale, each drawn at its detected diameter. Elongated responses (banks, ridges) are rejected. Minima are pits."
            : "Experimental archaeological mound detector: local maxima of a Difference-of-Gaussians relief signal, filtered by blobness/curvature to reject ridges and saddles. Minima of the same signal are pits."}
        </p>
        <div className="flex items-center gap-2">
        <Label className="text-sm shrink-0 w-20">Type</Label>
        <SegmentedToggle
          className="flex-1"
          value={(state.tellsPolarity ?? "mounds") as "mounds" | "pits" | "both"}
          onChange={(v) => setState({ tellsPolarity: v })}
          options={[
            { value: "mounds", label: "Mounds", tooltip: "Local maxima of the relief: tells, tumuli, platform mounds" },
            { value: "pits", label: "Pits", tooltip: "Local minima: quarries, sinkholes, craters, cisterns, robbed-out tombs" },
            { value: "both", label: "Both", tooltip: "Mounds in the outline colour, pits in the pit colour" },
          ]}
        />
        </div>
        <div className="flex items-center gap-2">
          <Label className="text-sm shrink-0 w-20">Detections</Label>
          <SegmentedToggle
            className="flex-1"
            value={state.tellsFrozen === true ? "frozen" : "live"}
            onChange={(v) => setState({ tellsFrozen: v === "frozen" })}
            options={[
              { value: "live", label: "Live", tooltip: "Detections refresh as you pan and zoom" },
              { value: "frozen", label: "Frozen", tooltip: "Detections pinned: panning and zooming won't refresh them" },
            ]}
          />
        </div>
        <CycleButtonGroup
          value={shownStyle}
          options={styleOptions}
          onChange={(v) => setState({ tellsStyle: v as AppState["tellsStyle"] })}
          onCycle={cycleTellsStyle}
          middle={shownStyle === "outline" ? (
            <div className="flex items-center gap-1">
              {state.tellsPolarity !== "pits" && (
                <ColorAlphaSwatch
                  title="Mound outline color — red by default; white or black read better over some ramps."
                  color={state.tellsOutlineColor}
                  onChange={(hex) => setState({ tellsOutlineColor: hex })}
                  size="h-7 w-7"
                  className="rounded"
                />
              )}
              {state.tellsPolarity !== "mounds" && (
                <ColorAlphaSwatch
                  title="Pit outline color — blue by default."
                  color={state.tellsPitColor ?? "#3b82f6"}
                  onChange={(hex) => setState({ tellsPitColor: hex })}
                  size="h-7 w-7"
                  className="rounded"
                />
              )}
            </div>
          ) : undefined}
        />
        <TellsFields state={state} setState={setState} tileSize={terrainTileSize} terrainMaxzoom={terrainMaxzoom} mapRef={mapRef} />
      </div>
    </Section>
  )
}
