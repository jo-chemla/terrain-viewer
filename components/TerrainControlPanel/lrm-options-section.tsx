import type { AppState, SetAppState } from "@/lib/app-state"
import type React from "react"
import { useMemo, useState } from "react"
import { RotateCcw } from "lucide-react"
import { Label } from "@/components/ui/label"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { MobileSlider, DraftBoundInput, clampMinCommit, clampMaxCommit, SegmentedToggle } from "./controls-components"
import { ColorRampSelectWithCustom, CustomRampStopsEditor } from "./custom-color-ramp"
import { colorRampsClassic, extractStops, DEFAULT_SLOPE_CUSTOM_STOPS } from "@/lib/color-ramps"
import { groundResolutionM } from "@/lib/normal-derived-protocol"
import { radiusToLevels, lrmMetricOf, LRM_METRIC_DEFAULT_SCALES, LRM_METRIC_DEFAULT_WEIGHTS } from "@/lib/lrm-protocol"
import { metricLocalReliefPlanAt } from "@iconem/maplibre-dem-modes/relief"
import { useAtomValue } from "jotai"
import { customTerrainSourcesAtom } from "@/lib/settings-atoms"
import { findTerrainSource } from "@/lib/terrain-catalog"

function formatMeters(meters: number): string {
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters)} m`
}

/** A length with one decimal below 10 m: pixel sizes and capped radii. */
const shortMeters = (m: number) => (m < 10 ? `${Math.round(m * 10) / 10} m` : formatMeters(m))

/** Numbers as text for a list input, each kept as typed where it parses. */
const cleanList = (text: string, fallback: string) => {
  const list = text.split(/[,;\s]+/).map((v) => Number(v)).filter((v) => Number.isFinite(v) && v >= 0)
  return list.length ? list.slice(0, 6).join(",") : fallback
}

type LrmMethod = "pyramid" | "gaussian"

const DEFAULTS = {
  lrmColorRamp: "lrm-diverging",
  lrmMin: undefined,
  lrmMax: undefined,
  lrmInvertColorRamp: false,
  lrmSymmetric: true,
  lrmRadius: 16,
  lrmMethod: "pyramid" as LrmMethod,
  lrmScalesM: LRM_METRIC_DEFAULT_SCALES,
  lrmScaleWeights: LRM_METRIC_DEFAULT_WEIGHTS,
  lrmCustomStops: DEFAULT_SLOPE_CUSTOM_STOPS,
  lrmCustomStopsDiscrete: false,
}

/** A short text field committed on blur or Enter: the lists of radii and weights. */
const DraftTextInput: React.FC<{ id: string; value: string; onCommit: (v: string) => void }> = ({ id, value, onCommit }) => {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <input
      id={id}
      type="text"
      inputMode="decimal"
      value={draft ?? value}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => { if (draft !== null) { onCommit(draft); setDraft(null) } }}
      onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur() }}
      className="h-6 py-1 px-1 min-w-0 flex-1 max-w-40 text-xs text-right bg-transparent border rounded"
    />
  )
}

// Fields-only (no Section wrapper/gate) — embedded inside ReliefVisualizationOptionsSection,
// which owns the "Local Relief Model" checkbox that conditionally renders this block
// underneath it.
export const LrmFields: React.FC<{
  state: AppState; setState: SetAppState
  // Actual tile grid size (256/512) of the active terrain source's maplibre
  // source config — the LRM protocol fetches tiles at this size, so it's the
  // correct divisor for turning a pixel radius into a real-world distance.
  tileSize?: number
}> = ({ state, setState, tileSize = 256 }) => {
  const isCustom = state.lrmColorRamp === "custom"
  const isDiscrete = state.lrmCustomStopsDiscrete ?? false
  const customStops = state.lrmCustomStops ?? DEFAULT_SLOPE_CUSTOM_STOPS

  const rampBounds = useMemo(() => {
    const ramp = colorRampsClassic[state.lrmColorRamp as keyof typeof colorRampsClassic] ?? colorRampsClassic["lrm-diverging"]
    const stops = extractStops(ramp.colors)
    return { min: Math.min(...stops), max: Math.max(...stops) }
  }, [state.lrmColorRamp])

  // LRM is diverging around 0 (raised vs. sunken relative to the regional trend) —
  // a symmetric -V..+V range is the natural default, same as Curvature/TPI.
  const symmetric = state.lrmSymmetric ?? true
  const magnitude = Math.max(
    Math.abs(state.lrmMin ?? rampBounds.min),
    Math.abs(state.lrmMax ?? rampBounds.max),
  )

  // Approximate ground size of the smoothing neighborhood at the viewport center —
  // informational only, computed with the same Web Mercator formula the protocol
  // itself uses to turn a pixel radius into a real-world distance, using the
  // active source's actual tile grid size (256 or 512) rather than assuming one.
  const radiusPx = state.lrmRadius ?? DEFAULTS.lrmRadius
  const radiusMeters = radiusPx * groundResolutionM(state.lat ?? 0, state.zoom ?? 0, tileSize)

  // The metric model: what it computes at this zoom. The tiles are the
  // source's own, at the zoom MapLibre loads for the view (never deeper than
  // the source's last level).
  const metric = lrmMetricOf(state)
  const customTerrainSources = useAtomValue(customTerrainSourcesAtom)
  const sourceMaxzoom = findTerrainSource(state.sourceA, customTerrainSources)?.maxzoom
  const tileZoom = Math.max(0, Math.min(sourceMaxzoom ?? 22, Math.floor((state.zoom ?? 0) + Math.log2(512 / tileSize))))
  const plan = metric ? metricLocalReliefPlanAt(state.lat ?? 0, tileZoom, tileSize, metric) : null
  const tooFine = plan ? plan.usedScalesM.filter((r) => r < plan.pixelM) : []

  return (
    <div className="space-y-4 pl-6">
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label className="text-sm font-medium">Color Ramp</Label>
          <Button variant="ghost" size="sm" className="h-6 px-2 cursor-pointer" onClick={() => setState(DEFAULTS)}>
            <RotateCcw className="h-3 w-3" />
          </Button>
        </div>
        <ColorRampSelectWithCustom
          ramps={colorRampsClassic}
          value={state.lrmColorRamp}
          onValueChange={(value) => setState({
            lrmColorRamp: value,
            lrmMin: undefined,
            lrmMax: undefined,
          })}
          anchorKey="slope-plantopo"
          customStops={customStops}
          customStopsDiscrete={isDiscrete}
        />
      </div>

      <div className="space-y-2">
        <Label className="text-sm font-medium">Smoothing</Label>
        <SegmentedToggle<LrmMethod>
          value={metric ? "gaussian" : "pyramid"}
          onChange={(v) => setState(v === "gaussian"
            // Relief against a few metres of smoothing is a few decimetres: the
            // range follows the method, unless it was set by hand.
            ? { lrmMethod: v, ...(state.lrmMin === -20 && state.lrmMax === 20 ? { lrmMin: -1, lrmMax: 1 } : {}) }
            : { lrmMethod: v, ...(state.lrmMin === -1 && state.lrmMax === 1 ? { lrmMin: -20, lrmMax: 20 } : {}) })}
          options={[
            { value: "pyramid", label: "Pixels (fast)", tooltip: "The ground smoothed by a coarser tile of the pyramid: a mean over a square whose size in metres changes with the zoom." },
            { value: "gaussian", label: "Metres (Gaussian)", tooltip: "The ground smoothed by Gaussians whose radii are in metres, at several scales: the same picture at every zoom." },
          ]}
        />
      </div>

      {metric && plan && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <Label className="text-sm font-medium" htmlFor="lrm-scales">Radii (m)</Label>
            <DraftTextInput id="lrm-scales" value={state.lrmScalesM} onCommit={(v) => setState({ lrmScalesM: cleanList(v, LRM_METRIC_DEFAULT_SCALES) })} />
          </div>
          <div className="flex items-center justify-between gap-2">
            <Label className="text-sm font-medium" htmlFor="lrm-weights">Weights</Label>
            <DraftTextInput id="lrm-weights" value={state.lrmScaleWeights} onCommit={(v) => setState({ lrmScaleWeights: cleanList(v, LRM_METRIC_DEFAULT_WEIGHTS) })} />
          </div>
          <p className="text-xs text-muted-foreground">
            The terrain minus a Gaussian blur of itself at each radius (the blur&apos;s sigma is half the radius), mixed by the weights.
            At this zoom a pixel of the terrain is {shortMeters(plan.pixelM)}.
            {" "}The blur reads at most 256 pixels beyond a tile, so a radius is capped at {shortMeters(plan.maxRadiusM)} here
            {plan.capped ? <span className="text-foreground">: {metric.scalesM.filter((r, i) => r > plan.usedScalesM[i]).map((r) => `${r} m`).join(", ")} is drawn at that radius. Zoom out for the full one.</span> : "."}
            {tooFine.length > 0 && <span className="text-foreground"> A radius below one pixel ({tooFine.map((r) => `${r} m`).join(", ")}) shows almost nothing: zoom in.</span>}
          </p>
        </div>
      )}

      {!metric && <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label className="text-sm font-medium">Smoothing Radius (px)</Label>
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">≈ {formatMeters(radiusMeters)}</span>
            <DraftBoundInput
              value={radiusPx}
              onCommit={(v) => setState({ lrmRadius: Math.pow(2, radiusToLevels(v ?? DEFAULTS.lrmRadius)) })}
              className="h-6 py-1 px-1 w-14 text-xs text-right bg-transparent border rounded"
            />
          </div>
        </div>
        <MobileSlider
          sliderId="lrm:radius"
          min={1}
          max={6}
          step={1}
          value={radiusToLevels(radiusPx)}
          onValueChange={(exp) => setState({ lrmRadius: Math.pow(2, exp as number) })}
          className="w-full cursor-pointer"
        />
      </div>}

      {isCustom ? (
        <CustomRampStopsEditor
          customStops={customStops}
          onStopsChange={(stops) => setState({ lrmCustomStops: stops })}
          isDiscrete={isDiscrete}
          onDiscreteChange={(discrete) => setState({ lrmCustomStopsDiscrete: discrete })}
        />
      ) : (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label className="text-sm font-medium">LRM Range (m)</Label>
            {symmetric ? (
              <DraftBoundInput
                value={magnitude}
                onCommit={(v) => setState({ lrmMin: -Math.abs(v ?? 0), lrmMax: Math.abs(v ?? 0) })}
                className="h-6 py-1 px-1 w-14 text-xs text-right bg-transparent border rounded"
              />
            ) : (
              <div className="flex items-center gap-2">
                <DraftBoundInput
                  value={state.lrmMin ?? rampBounds.min}
                  onCommit={(v) => setState({ lrmMin: clampMinCommit(v, state.lrmMax ?? rampBounds.max) })}
                  className="h-6 py-1 px-1 w-12 text-xs text-right bg-transparent border rounded"
                />
                <DraftBoundInput
                  value={state.lrmMax ?? rampBounds.max}
                  onCommit={(v) => setState({ lrmMax: clampMaxCommit(v, state.lrmMin ?? rampBounds.min) })}
                  className="h-6 py-1 px-1 w-12 text-xs text-right bg-transparent border rounded"
                />
              </div>
            )}
          </div>
          {symmetric ? (
            <MobileSlider
              sliderId="lrm:range"
              // A symmetric magnitude of exactly 0 collapses min/max to the same
              // value (a degenerate, useless range) — floor it at the step instead.
              min={1}
              max={100}
              step={1}
              value={magnitude}
              onValueChange={(v) => setState({ lrmMin: -v, lrmMax: v })}
              className="w-full cursor-pointer"
            />
          ) : (
            <MobileSlider
              sliderId="lrm:range"
              min={-100}
              max={100}
              step={1}
              value={[state.lrmMin ?? rampBounds.min, state.lrmMax ?? rampBounds.max]}
              onValueChange={([min, max]) => setState({ lrmMin: Math.min(min, max), lrmMax: Math.max(min, max) })}
              className="w-full cursor-pointer"
            />
          )}
        </div>
      )}

      <div className="flex gap-2">
        {!isCustom && (
        <div className="flex flex-1 items-center gap-2">
          <Checkbox
            id="lrm-symmetric"
            checked={symmetric}
            onCheckedChange={(checked) => setState({ lrmSymmetric: checked === true })}
            className="cursor-pointer"
          />
          <Label htmlFor="lrm-symmetric" className="text-sm font-medium cursor-pointer">
            Symmetric Range
          </Label>
        </div>
        )}

        <div className="flex flex-1 items-center gap-2">
          <Checkbox
            id="lrm-invert-color-ramp"
            checked={state.lrmInvertColorRamp || false}
            onCheckedChange={(checked) => setState({ lrmInvertColorRamp: checked === true })}
            className="cursor-pointer"
          />
          <Label htmlFor="lrm-invert-color-ramp" className="text-sm font-medium cursor-pointer">
            Invert Ramp
          </Label>
        </div>
      </div>
    </div>
  )
}
