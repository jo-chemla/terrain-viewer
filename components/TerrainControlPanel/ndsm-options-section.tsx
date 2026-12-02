import { stateField, type AppState, type SetAppState } from "@/lib/app-state"
import type React from "react"
import { useCallback, useMemo, useState } from "react"
import { useAtomValue } from "jotai"
import { Loader2, RotateCcw, Sigma } from "lucide-react"
import type { MapRef } from "react-map-gl/maplibre"
import { Label } from "@/components/ui/label"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { pushToast } from "@/components/ui/toast"
import { MobileSlider, DraftBoundInput, clampMinCommit, clampMaxCommit } from "./controls-components"
import { ColorRampSelectWithCustom, CustomRampStopsEditor } from "./custom-color-ramp"
import { SourceCombobox } from "./source-combobox"
import { measureDifference } from "./diff-auto-offset"
import { colorRampsClassic, extractStops, DEFAULT_SLOPE_CUSTOM_STOPS } from "@/lib/color-ramps"
import { customTerrainSourcesAtom, mapboxKeyAtom, maptilerKeyAtom, titilerEndpointAtom } from "@/lib/settings-atoms"
import { findTerrainSource, withWorldwideDefaults } from "@/lib/terrain-catalog"
import { NDSM_DEADBAND_MAX, NDSM_DEADBAND_SLIDER_MAX, deadbandFromSlider, deadbandToSlider, NDSM_DEFAULT_LOOK, NDSM_RANGE_MIN, NDSM_RANGE_SLIDER_STEPS, rangeFromSlider, rangeToSlider, ndsmRangeForRamp, withNdsmSubtrahend } from "@/lib/ndsm-mode"
import { activeViews } from "@/lib/grid-layouts"
import { effectiveGridLayout, parseVizViews, viewDrawsMode } from "@/lib/viz-views"
import { useClientDemUpstream } from "@/components/LayersAndSources/MapSources"
import { Tip } from "@/components/ui/tooltip"
import type { TerraDraw } from "terra-draw"
import { NdsmVolumeTool } from "./ndsm-volume-tool"

const DEFAULTS = {
  ...NDSM_DEFAULT_LOOK,
  ndsmCustomStops: DEFAULT_SLOPE_CUSTOM_STOPS,
  ndsmCustomStopsDiscrete: false,
}

/** A named ramp's lowest and highest stop (the defaults' ramp when unknown). */
function rampDomain(id: string): { min: number; max: number } {
  const ramp = colorRampsClassic[id as keyof typeof colorRampsClassic] ?? colorRampsClassic[NDSM_DEFAULT_LOOK.ndsmColorRamp]
  const stops = extractStops(ramp.colors)
  return { min: Math.min(...stops), max: Math.max(...stops) }
}

/** The first view that draws the mode: its terrain is the one named in the
 *  formula line and sampled by the offset measurement. */
function firstNdsmView(state: Record<string, any>): string {
  if (!state.splitStyle || state.splitStyle === "off" || state.vizSync !== false) return "A"
  const v = parseVizViews(state.vizViews || "")
  return activeViews(effectiveGridLayout(state)).find((side) => viewDrawsMode(v, "showNdsm", side) && viewDrawsMode(v, "showReliefVisualization", side)) ?? "A"
}

// Fields-only (no Section wrapper/gate) — embedded inside
// ReliefVisualizationOptionsSection under the "nDSM / Difference"
// checkbox. The subtrahend and the direction always show (the mode draws
// nothing without a subtrahend); the ramp, the range and the offset are the
// section's advanced settings, as for its neighbors.
export const NdsmFields: React.FC<{
  state: AppState; setState: SetAppState
  advanced: boolean
  mapRef?: React.RefObject<MapRef | null>
  /** The app's drawing tool, for the change volume's polygon. */
  draw?: TerraDraw | null
}> = ({ state, setState, advanced, mapRef, draw = null }) => {
  const customTerrainSources = useAtomValue(customTerrainSourcesAtom)
  const mapboxKey = useAtomValue(mapboxKeyAtom)
  const maptilerKey = useAtomValue(maptilerKeyAtom)
  const titilerEndpoint = useAtomValue(titilerEndpointAtom)

  const subtrahend: string = state.ndsmSubtrahend ?? ""
  const side = firstNdsmView(state)
  const terrainId: string = stateField<string>(state, `source${side}`) ?? state.sourceA
  // Every terrain source but differences (one level, as for the difference
  // source), plus the current subtrahend when a link named a library entry
  // the user has not added.
  const sources = useMemo(() => withNdsmSubtrahend(customTerrainSources, subtrahend), [customTerrainSources, subtrahend])
  const options = useMemo(
    () => withWorldwideDefaults(sources).filter((s) => s.type !== "dem-diff").map((s) => ({ id: s.id, name: s.name })),
    [sources],
  )
  // The formula line: short names where the catalog has them.
  const label = (s?: { name: string; shortName?: string }) => s?.shortName ?? s?.name
  const terrainName = label(findTerrainSource(terrainId, sources)) ?? terrainId
  const subtrahendName = label(findTerrainSource(subtrahend, sources))
  const invert = state.ndsmInvert ?? false

  // The offset measurement samples the same two templates the layer draws.
  const opTerrain = useClientDemUpstream(subtrahend ? terrainId : "", sources, mapboxKey, maptilerKey, titilerEndpoint)
  const opSubtrahend = useClientDemUpstream(subtrahend, sources, mapboxKey, maptilerKey, titilerEndpoint)
  const [busy, setBusy] = useState(false)
  const offset: number = state.ndsmOffset ?? 0
  const measure = useCallback(async () => {
    const map = mapRef?.current?.getMap()
    if (!map || !opTerrain || !opSubtrahend) {
      pushToast({ key: "ndsm-offset", tone: "warn", title: "Cannot sample the difference yet", body: "Both sources have to be resolvable first: one is still loading its metadata, or no subtrahend is chosen." })
      return
    }
    setBusy(true)
    try {
      const m = invert ? await measureDifference(map, opSubtrahend, opTerrain) : await measureDifference(map, opTerrain, opSubtrahend)
      if (!m.ok) {
        pushToast({ key: "ndsm-offset", tone: "warn", title: "Not enough overlap on screen", body: `Only ${m.count} pixels had both sources here. Move to where both have data and try again.` })
        return
      }
      // The offset is added to the difference: minus what was measured.
      const next = Math.round(-m.mean * 10) / 10
      setState({ ndsmOffset: next })
      pushToast({
        key: "ndsm-offset",
        title: `Offset set to ${next > 0 ? "+" : ""}${next} m`,
        body: `Interquartile mean of ${m.count.toLocaleString()} samples over ${m.tiles} tile${m.tiles === 1 ? "" : "s"} at z${m.z} (median ${m.median >= 0 ? "+" : ""}${m.median.toFixed(1)} m). The difference now centers on zero for this area; press again to reset.`,
        duration: 8000,
      })
    } finally {
      setBusy(false)
    }
  }, [mapRef, opTerrain, opSubtrahend, invert, setState])

  const isCustom = state.ndsmColorRamp === "custom"
  const isDiscrete = state.ndsmCustomStopsDiscrete ?? false
  const customStops = state.ndsmCustomStops ?? DEFAULT_SLOPE_CUSTOM_STOPS
  const rampBounds = useMemo(() => rampDomain(state.ndsmColorRamp), [state.ndsmColorRamp])
  const symmetric = state.ndsmSymmetric ?? true
  const min: number = state.ndsmMin ?? rampBounds.min
  const max: number = state.ndsmMax ?? rampBounds.max
  const magnitude = Math.max(Math.abs(min), Math.abs(max))
  const sliderMax = Math.max(100, Math.ceil(magnitude))
  const hasOffset = offset !== 0
  const deadband: number = state.ndsmDeadband ?? 0
  // Off is 0 (absent from the URL); a typed value is kept exact to the
  // centimetre (the tiles round to it), the slider moves in its own steps.
  const commitDeadband = (v: number | undefined) =>
    setState({ ndsmDeadband: v && Number.isFinite(v) && v > 0 ? Math.min(NDSM_DEADBAND_MAX, Math.round(v * 100) / 100) : 0 })
  const sameAsTerrain = !!subtrahend && subtrahend === terrainId

  return (
    <div className="space-y-4 pl-6 min-w-0">
      <div className="space-y-2 min-w-0">
        <Label htmlFor="ndsm-subtrahend" className="text-sm font-medium">Subtract (e.g. a DTM, or an earlier date)</Label>
        <SourceCombobox id="ndsm-subtrahend" value={subtrahend} onChange={(id) => setState({ ndsmSubtrahend: id })} options={options} placeholder="Search a terrain source…" />
        {sameAsTerrain ? (
          <p className="text-xs text-destructive break-words">This is view {side}'s own terrain: the difference would be 0 everywhere. Pick another source.</p>
        ) : subtrahendName ? (
          <Tip content="What the layer shows, in meters"><p className="text-xs text-muted-foreground break-words">
            = {invert ? subtrahendName : terrainName} − {invert ? terrainName : subtrahendName}
          </p></Tip>
        ) : (
          <p className="text-xs text-muted-foreground break-words">
            {subtrahend ? "This source is not in your list: add it from the terrain library." : "The layer shows this view's terrain minus the source chosen here. The view keeps its own terrain for hillshade and 3D."}
          </p>
        )}
        <div className="flex items-center gap-2">
          <Checkbox
            id="ndsm-invert"
            checked={invert}
            onCheckedChange={(checked) => setState({ ndsmInvert: checked === true })}
            className="cursor-pointer"
          />
          <Label htmlFor="ndsm-invert" className="text-sm font-medium cursor-pointer">
            Invert (subtracted source − terrain)
          </Label>
        </div>
      </div>

      {advanced && (<>
        <div className="space-y-2 min-w-0">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <Label className="text-sm font-medium">Color Ramp</Label>
            <Tip content="Reset the ramp and range (diverging, symmetric, ±25 m)"><Button variant="ghost" size="sm" className="h-6 px-2 shrink-0 cursor-pointer" aria-label="Reset the ramp and range" onClick={() => setState(DEFAULTS)}>
              <RotateCcw className="h-3 w-3" />
            </Button></Tip>
          </div>
          <ColorRampSelectWithCustom
            ramps={colorRampsClassic}
            value={state.ndsmColorRamp}
            // A diverging ramp over a range that does not cross 0 turns the
            // range symmetric: the checkbox below shows the switch.
            onValueChange={(value) => setState({ ndsmColorRamp: value, ...(value === "custom" ? {} : ndsmRangeForRamp(rampDomain(value), { ndsmMin: min, ndsmMax: max })) })}
            anchorKey="ndsm-heights"
            customStops={customStops}
            customStopsDiscrete={isDiscrete}
            sessionEdit={false}
          />
        </div>

        {isCustom ? (
          <CustomRampStopsEditor
            customStops={customStops}
            onStopsChange={(stops) => setState({ ndsmCustomStops: stops })}
            isDiscrete={isDiscrete}
            onDiscreteChange={(discrete) => setState({ ndsmCustomStopsDiscrete: discrete })}
          />
        ) : (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className="text-sm font-medium">Range (m)</Label>
              {symmetric ? (
                <DraftBoundInput
                  value={magnitude}
                  onCommit={(v) => {
                    const m = Math.max(NDSM_RANGE_MIN, Math.round(Math.abs(v ?? 0) * 100) / 100)
                    setState({ ndsmMin: -m, ndsmMax: m })
                  }}
                  step={0.01}
                  className="h-6 py-1 px-1 w-14 text-xs text-right bg-transparent border rounded"
                />
              ) : (
                <div className="flex items-center gap-2">
                  <DraftBoundInput
                    value={min}
                    onCommit={(v) => setState({ ndsmMin: clampMinCommit(v, max - NDSM_RANGE_MIN) })}
                    step={0.01}
                    className="h-6 py-1 px-1 w-12 text-xs text-right bg-transparent border rounded"
                  />
                  <DraftBoundInput
                    value={max}
                    onCommit={(v) => setState({ ndsmMax: clampMaxCommit(v, min + NDSM_RANGE_MIN) })}
                    step={0.01}
                    className="h-6 py-1 px-1 w-12 text-xs text-right bg-transparent border rounded"
                  />
                </div>
              )}
            </div>
            {symmetric ? (
              <MobileSlider
                sliderId="ndsm:range"
                min={0}
                max={NDSM_RANGE_SLIDER_STEPS}
                step={1}
                value={rangeToSlider(magnitude, sliderMax)}
                onValueChange={(v) => {
                  const m = rangeFromSlider(v as number, sliderMax)
                  setState({ ndsmMin: -m, ndsmMax: m })
                }}
                className="w-full cursor-pointer"
              />
            ) : (
              <MobileSlider
                sliderId="ndsm:range"
                min={-sliderMax}
                max={sliderMax}
                step={NDSM_RANGE_MIN}
                value={[min, max]}
                onValueChange={([lo, hi]) => setState({ ndsmMin: Math.min(lo, hi), ndsmMax: Math.max(lo, hi) })}
                className="w-full cursor-pointer"
              />
            )}
          </div>
        )}

        <div className="flex gap-2">
          {!isCustom && (
            <div className="flex flex-1 items-center gap-2">
              <Checkbox
                id="ndsm-symmetric"
                checked={symmetric}
                onCheckedChange={(checked) => setState(checked === true ? { ndsmSymmetric: true, ndsmMin: -magnitude, ndsmMax: magnitude } : { ndsmSymmetric: false })}
                className="cursor-pointer"
              />
              <Label htmlFor="ndsm-symmetric" className="text-sm font-medium cursor-pointer">
                Symmetric Range
              </Label>
            </div>
          )}
          <div className="flex flex-1 items-center gap-2">
            <Checkbox
              id="ndsm-invert-color-ramp"
              checked={state.ndsmInvertColorRamp || false}
              onCheckedChange={(checked) => setState({ ndsmInvertColorRamp: checked === true })}
              className="cursor-pointer"
            />
            <Label htmlFor="ndsm-invert-color-ramp" className="text-sm font-medium cursor-pointer">
              Invert Ramp
            </Label>
          </div>
        </div>

        {/* Offset and Min. Change share one grid: label, slider, Σ, value,
            unit, so the two number inputs sit in the same column. The offset
            is the difference source's own (diff-auto-offset.tsx): typed, or
            measured from the tiles on screen. The Min. Change is applied to
            the tiles' values (after the offset, before the ramp), so any
            ramp, invert or range works with it; the offset measurement reads
            the sources, not these tiles. */}
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto_auto] items-center gap-x-1.5 gap-y-3 min-w-0">
          <Label className="text-sm font-medium pr-1">Offset</Label>
          <span />
          <Tooltip>
            <TooltipTrigger
              render={
                <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0 cursor-pointer" disabled={busy} aria-label={hasOffset ? "Reset the offset" : "Measure the offset"}
                  onClick={() => (hasOffset ? setState({ ndsmOffset: 0 }) : void measure())}>
                  {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : hasOffset ? <RotateCcw className="h-3.5 w-3.5" /> : <Sigma className="h-3.5 w-3.5" />}
                </Button>
              }
            />
            <TooltipContent>
              <p className="max-w-[260px] break-words">
                {hasOffset
                  ? "Reset the offset to 0 m. Use this for a true nDSM: zero means bare earth, and the measured constant was the height of what stands on it."
                  : "Measure the constant between the two sources over the area on screen (interquartile mean) and set the offset so the difference centers on zero: for a datum or co-registration difference, or two dates of the same ground."}
              </p>
            </TooltipContent>
          </Tooltip>
          <DraftBoundInput
            value={offset}
            onCommit={(v) => setState({ ndsmOffset: v && Number.isFinite(v) ? Math.round(v * 10) / 10 : 0 })}
            placeholder="0"
            aria-label="Offset (m)"
            className="h-6 py-1 px-1 w-16 min-w-0 text-xs text-right bg-transparent border rounded tabular-nums"
            step={0.1}
          />
          <span className="text-xs text-muted-foreground">m</span>

          <Tip content={`Differences smaller than this, either way, are not drawn: hide changes below the DEMs' own error (their noise floor). Up to ${NDSM_DEADBAND_MAX} m, in finer steps under 2 m`}>
            <Label className="text-sm font-medium pr-1 whitespace-nowrap">Min. Change</Label>
          </Tip>
          <MobileSlider
            sliderId="ndsm:deadband"
            min={0}
            max={NDSM_DEADBAND_SLIDER_MAX}
            step={1}
            value={deadbandToSlider(deadband)}
            onValueChange={(v) => commitDeadband(deadbandFromSlider(v as number))}
            className="w-full min-w-0 cursor-pointer"
            aria-label="Min. Change"
          />
          <span className="w-6" />
          <DraftBoundInput
            value={deadband || undefined}
            onCommit={commitDeadband}
            placeholder="off"
            aria-label="Min. Change (m)"
            className="h-6 py-1 px-1 w-16 min-w-0 text-xs text-right bg-transparent border rounded tabular-nums"
            step={0.05}
          />
          <span className="text-xs text-muted-foreground">m</span>
        </div>
      </>)}

      {/* Cut / fill / net over a drawn polygon, from the same difference
          (offset and Min. Change included, whether Advanced shows them). */}
      {subtrahend && !sameAsTerrain && (
        <NdsmVolumeTool
          draw={draw}
          mapRef={mapRef}
          minuend={invert ? opSubtrahend : opTerrain}
          subtrahend={invert ? opTerrain : opSubtrahend}
          offsetM={offset}
          deadbandM={deadband}
        />
      )}
    </div>
  )
}
