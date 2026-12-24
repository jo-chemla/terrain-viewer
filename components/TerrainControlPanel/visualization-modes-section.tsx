import type { AppState, SetAppState } from "@/lib/app-state"
import type React from "react"
import { perViewProps } from "@/lib/viz-views"
import { riverRemOn } from "@/lib/river-rem-atoms"
import { useState } from "react"
import { useAtom, useSetAtom } from "jotai"
import { activeProjectConfigAtom, vizModePinnedAtom, dataLayersModalOpenAtom } from "@/lib/settings-atoms"
import { Section, CheckboxWithSlider, SectionFoldPinToggle, TooltipIconButton } from "./controls-components"
import { Layers, RefreshCw, Blend } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { VIZ_PRESETS } from "@/lib/viz-presets"
import { splitRatioAtom } from "@/lib/layout-constants"
import { Switch } from "@/components/ui/switch"
import { Label } from "@/components/ui/label"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Separator } from "@/components/ui/separator"

export const VisualizationModesSection: React.FC<{
  state: AppState; setState: SetAppState
  isOpen: boolean
  onOpenChange: (open: boolean) => void
}> = ({ state, setState, isOpen, onOpenChange }) => {
  const perViewFor = perViewProps(state, setState)
  const [activeProjectConfig] = useAtom(activeProjectConfigAtom)
  const [vizModePinned, setVizModePinned] = useAtom(vizModePinnedAtom)
  const openDataLayers = useSetAtom(dataLayersModalOpenAtom)
  const setSplitRatio = useSetAtom(splitRatioAtom)
  // While pinned, clicking the section TITLE can't collapse it (not just
  // "Fold all sections") — it's a no-op that shakes the pin instead. The
  // three-state control in the header is the way out: folded -> expanded ->
  // pinned -> folded.
  const [wiggleNonce, setWiggleNonce] = useState(0)
  const handleOpenChange = (open: boolean) => {
    if (!open && vizModePinned) {
      setWiggleNonce((n) => n + 1)
      return
    }
    onOpenChange(open)
  }
  const hideContours = activeProjectConfig?.hiddenSections?.includes("contour") ?? false
  const hideTerrainAnalysis = activeProjectConfig?.hiddenSections?.includes("terrainAnalysis") ?? false
  const hideReliefVisualization = activeProjectConfig?.hiddenSections?.includes("reliefVisualization") ?? false
  const hideTellsDetector = activeProjectConfig?.hiddenSections?.includes("tellsDetector") ?? false

  return (
    <Section
      id="tour-viz-modes"
      title="Visualization Modes"
      isOpen={isOpen}
      onOpenChange={handleOpenChange}
      headerExtra={
        <div className="flex items-center gap-1">
          {/* Named blends of several modes (lib/viz-presets.ts): the modes,
              ramps and ranges only, the place and the source stay. */}
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button id="viz-presets" variant="ghost" size="sm" className="h-6 w-6 p-0 cursor-pointer text-muted-foreground" aria-label="Presets: blends of several modes" title="Presets: blends of several modes" />}>
              <Blend className="h-4 w-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-w-[min(20rem,calc(100vw-2rem))]">
              {VIZ_PRESETS.map((preset) => (
                <DropdownMenuItem key={preset.id} className="cursor-pointer flex-col items-start gap-0.5 whitespace-normal" onClick={() => {
                  // The wipe's live position is an atom (the URL follows it): moved with the state.
                  if (typeof preset.state.splitRatio === "number") setSplitRatio(preset.state.splitRatio)
                  // A blend of two views reads one terrain: view B takes view A's.
                  setState(preset.sameTerrainOnB ? { ...preset.state, sourceB: state.sourceA } : preset.state)
                }}>
                  <span className="text-sm font-medium break-words">{preset.name}</span>
                  <span className="text-xs text-muted-foreground break-words">{preset.description}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          {/* The picture version of this very list, so it sits next to the
              list rather than up in the panel's own title bar. */}
          <TooltipIconButton
            icon={Layers}
            tooltip="Data layers: every visualization mode, with a picture"
            onClick={() => openDataLayers(true)}
          />
        </div>
      }
      headerChevron={
        <SectionFoldPinToggle
          isOpen={isOpen}
          pinned={vizModePinned}
          wiggleNonce={wiggleNonce}
          onChange={({ isOpen: open, pinned }) => { setVizModePinned(pinned); onOpenChange(open) }}
        />
      }
    >
      {/* Per-view modes (lib/viz-views.ts): synced by default. Off, in a
          split / grid layout, every mode's checkbox becomes the view grid. */}
      {state.splitStyle !== "off" && (
        <div className="flex items-center gap-2 pb-1">
          <Switch id="viz-sync" checked={state.vizSync !== false} onCheckedChange={(v) => setState({ vizSync: v })} className="cursor-pointer" />
          <Tooltip>
            <TooltipTrigger render={<Label htmlFor="viz-sync" className="flex cursor-pointer items-center gap-1.5 text-sm"><RefreshCw className="h-3.5 w-3.5 text-muted-foreground" /> Sync viz modes across views</Label>} />
            <TooltipContent><p>On: every mode draws on every map view. Off: each mode's checkbox becomes the view grid, to put slope on one view and hillshade on another. Mostly for advanced users: with it off, a mode you tick may show on fewer views than you expect. Clicking a mode's name puts it back on every view.</p></TooltipContent>
          </Tooltip>
        </div>
      )}
      {!hideContours && (
        <CheckboxWithSlider perView={perViewFor("showContoursAndGraticules")} id="contours" gotoSection="contour" checked={state.showContoursAndGraticules} onCheckedChange={(checked) => setState({ showContoursAndGraticules: checked })} label="Contours + GeoGrid" hideSlider={true} tooltip="Controllable contours (minor/major elevation difference)" />
      )}
      {/* Native MapLibre hillshade — its own independent viz mode, entirely
          separate from "Lighting Effects" below. See Options: Hillshade for
          method/illumination/color controls. */}
      <CheckboxWithSlider perView={perViewFor("showHillshade")}
        id="hillshade" gotoSection="hillshade"
        checked={state.showHillshade}
        onCheckedChange={(checked) => setState({ showHillshade: checked })}
        label="Hillshade"
        tooltip="Hillshade rendering — method (standard/igor/combined/multidirectional/basic), illumination direction/altitude etc"
        sliderValue={state.hillshadeOpacity}
        onSliderChange={(value) => setState({ hillshadeOpacity: value })}
      />
      {/* River REM: height above the river (lib/river-rem-atoms.ts
          riverRemOn). Offered in rem mode only, where it is on unless the
          link says showRiverRem=false; the terrain mode has no such row and
          draws no REM. Every view draws view A's REM, so no per-view grid. */}
      {state.appMode === "rem" && (
        <CheckboxWithSlider
          id="river-rem"
          checked={riverRemOn(state)}
          onCheckedChange={(checked) => setState({ showRiverRem: checked ? null : false })}
          label="River REM"
          tooltip="Relative Elevation Model: the terrain's height above the nearest river, from OpenStreetMap's centerline (River REM sections for the river, detrending and colors)"
          sliderValue={state.remOpacity ?? 1}
          onSliderChange={(value) => setState({ remOpacity: value })}
        />
      )}
      <CheckboxWithSlider perView={perViewFor("showRasterBasemap")} id="terrain-raster" gotoSection="rasterBasemap" checked={state.showRasterBasemap} onCheckedChange={(checked) => setState({ showRasterBasemap: checked })} label="Raster Basemap" sliderValue={state.rasterBasemapOpacity} onSliderChange={(value) => setState({ rasterBasemapOpacity: value })} tooltip="Raster Basemap source (predefined aerial/satellite or BYOD)" />
      <CheckboxWithSlider perView={perViewFor("showColorRelief")} id="color-relief" gotoSection="hypsometricTint" checked={state.showColorRelief} onCheckedChange={(checked) => setState({ showColorRelief: checked })} label="Elevation Hypso" sliderValue={state.colorReliefOpacity} onSliderChange={(value) => setState({ colorReliefOpacity: value })} tooltip="Hypsometric/Color relief colorramp altitude representation" />
      {/* Separates the "basic" modes above (contours/hillshade/basemap/hypso)
          from the more advanced derived-analysis ones below. Darker than the
          default --border (which is barely visible) — bg-foreground/NN
          instead of a hardcoded hex so it stays readable in both themes,
          same trick controls-components.tsx's MacroSeparator already uses. */}
      <Separator className="bg-foreground/33" />
      {/* What used to be one merged "Slope, LRM and More" toggle is now two —
          Relief Visualization (multi-scale relief/visibility: LRM/SVF/Openness)
          and Terrain Analysis (surface derivatives + neighborhood statistics: Slope/
          Aspect/Curvature/Blobness/TPI/TRI/Roughness) — see
          relief-visualization-section.tsx / terrain-analysis-section.tsx. */}
      {!hideReliefVisualization && (
        <CheckboxWithSlider perView={perViewFor("showReliefVisualization")}
          id="relief-visualization" gotoSection="reliefVisualization"
          checked={state.showReliefVisualization}
          onCheckedChange={(checked) => setState({ showReliefVisualization: checked })}
          label="Relief Visualization"
          sliderValue={state.reliefVisualizationOpacity}
          tooltip="Relief Visualization: LRM relative altitude to neighborhood, Sky View Factor SVF, Openness, Local Dominance"
          onSliderChange={(value) => setState({ reliefVisualizationOpacity: value })}
        />
      )}
      {!hideTerrainAnalysis && (
        <CheckboxWithSlider perView={perViewFor("showTerrainAnalysis")}
          id="terrain-analysis" gotoSection="terrainAnalysis"
          checked={state.showTerrainAnalysis}
          onCheckedChange={(checked) => setState({ showTerrainAnalysis: checked })}
          label="Terrain Analysis"
          tooltip="Terrain Analysis: Surface Derivatives and Neighborhood statistics (Slope, Aspect, Curvature, Blobness, TPI, TRI, Roughness)"
          sliderValue={state.terrainAnalysisOpacity}
          onSliderChange={(value) => setState({ terrainAnalysisOpacity: value })}
        />
      )}
      {/* Matcap + Phong, both raster-tile protocols draped over 3D terrain —
          see Options: Lighting Effects for material/light controls. */}
      <CheckboxWithSlider perView={perViewFor("showLightingEffects")}
        id="lighting-effects" gotoSection="lightingEffects"
        checked={state.showLightingEffects}
        onCheckedChange={(checked) => setState({ showLightingEffects: checked })}
        label="Lighting Effects"
        tooltip="Matcap and Phong surface shading"
        sliderValue={state.lightingEffectsOpacity}
        onSliderChange={(value) => setState({ lightingEffectsOpacity: value })}
      />
      {/* Fog/sky only affects maplibre's 3D/globe rendering pipeline — meaningless
          (and was rendering a dead control) in flat 2D — but lives last in this
          list whenever it does apply. */}
      {(state.viewMode === "3d" || state.viewMode === "globe") && (
        <CheckboxWithSlider perView={perViewFor("showBackground")} id="background" gotoSection="background" checked={state.showBackground} onCheckedChange={(checked) => setState({ showBackground: checked })} label="Background + Fog/Sky" hideSlider />
      )}
      {state.tellsBeta && !hideTellsDetector && (
        <>
          <Separator className="bg-foreground/33" />
          <CheckboxWithSlider perView={perViewFor("showTellsDetector")}
            id="tells-visibility" gotoSection="tellsDetector"
            checked={state.showTellsDetector}
            onCheckedChange={(checked) => setState({ showTellsDetector: checked === true })}
            label="Mound Detector"
            tooltip="Turns the experimental mound detector on/off — its own Mound Candidates section (style, thresholds, a separate marker-visibility toggle) appears once this is on."
            hideSlider
          />
        </>
      )}
    </Section>
  )
}
