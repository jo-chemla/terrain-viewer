import type { AppState, SetAppState } from "@/lib/app-state"
import type React from "react"
import { useMemo } from "react"
import { RotateCcw } from "lucide-react"
import { Label } from "@/components/ui/label"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { MobileSlider, DraftBoundInput, clampMinCommit, clampMaxCommit } from "./controls-components"
import { ColorRampSelectWithCustom, CustomRampStopsEditor } from "./custom-color-ramp"
import { colorRampsClassic, extractStops, DEFAULT_SLOPE_CUSTOM_STOPS } from "@/lib/color-ramps"
import { groundResolutionM } from "@/lib/normal-derived-protocol"
import { SlowTileProgress } from "./slow-tile-progress"

function formatMeters(meters: number): string {
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters)} m`
}

const DEFAULTS = {
  localDominanceColorRamp: "local-dominance-default",
  localDominanceMin: undefined,
  localDominanceMax: undefined,
  localDominanceInvertColorRamp: false,
  localDominanceSymmetric: false,
  localDominanceMinRadius: 8,
  localDominanceMaxRadius: 32,
  localDominanceCustomStops: DEFAULT_SLOPE_CUSTOM_STOPS,
  localDominanceCustomStopsDiscrete: false,
}

// The annulus is sampled one ring per pyramid octave (see
// lib/local-dominance-protocol.ts), so only powers of two are meaningful — the
// slider works in log2 space and the radii snap to 2,4,…,64 px.
const OCTAVE_MIN = 1 // 2px
const OCTAVE_MAX = 6 // 64px
const octaveOf = (px: number) => Math.min(OCTAVE_MAX, Math.max(OCTAVE_MIN, Math.round(Math.log2(Math.max(2, px)))))

// Fields-only (no Section wrapper/gate) — embedded inside ReliefVisualizationOptionsSection,
// which owns the "Local Dominance" checkbox that conditionally renders this block
// underneath it. Same shape as SvfFields, but with a [min,max] radius annulus
// (Local Dominance averages downward view angles over a ring of distances, so it
// takes two radii rather than SVF/Openness's single search radius) — see
// lib/local-dominance-protocol.ts.
export const LocalDominanceFields: React.FC<{
  state: AppState; setState: SetAppState
  tileSize?: number
}> = ({ state, setState, tileSize = 256 }) => {
  const isCustom = state.localDominanceColorRamp === "custom"
  const isDiscrete = state.localDominanceCustomStopsDiscrete ?? false
  const customStops = state.localDominanceCustomStops ?? DEFAULT_SLOPE_CUSTOM_STOPS

  const rampBounds = useMemo(() => {
    const ramp = colorRampsClassic[state.localDominanceColorRamp as keyof typeof colorRampsClassic] ?? colorRampsClassic["local-dominance-default"]
    const stops = extractStops(ramp.colors)
    return { min: Math.min(...stops), max: Math.max(...stops) }
  }, [state.localDominanceColorRamp])

  // Unlike TPI/Curvature, Local Dominance isn't naturally diverging around 0 (flat
  // ground sits at a small positive baseline, hence the default's asymmetric -5..15
  // range), so symmetric defaults off — but the option is offered the same way.
  const symmetric = state.localDominanceSymmetric ?? false
  const magnitude = Math.max(
    Math.abs(state.localDominanceMin ?? rampBounds.min),
    Math.abs(state.localDominanceMax ?? rampBounds.max),
  )

  // Snap to powers of two — that's all the octave sampler uses.
  const minRadius = 2 ** octaveOf(state.localDominanceMinRadius ?? DEFAULTS.localDominanceMinRadius)
  const maxRadius = 2 ** octaveOf(state.localDominanceMaxRadius ?? DEFAULTS.localDominanceMaxRadius)
  const resM = groundResolutionM(state.lat ?? 0, state.zoom ?? 0, tileSize)

  // Commit as octave exponents mapped back to px, min ≤ max (a collapsed annulus
  // would sample a single ring, which is fine — one octave).
  const setOctaves = (loExp: number, hiExp: number) =>
    setState({ localDominanceMinRadius: 2 ** Math.min(loExp, hiExp), localDominanceMaxRadius: 2 ** Math.max(loExp, hiExp) })

  return (
    <div className="space-y-4 pl-6">
      <SlowTileProgress mode="local-dominance" />
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label className="text-sm font-medium">Color Ramp</Label>
          <Button variant="ghost" size="sm" className="h-6 px-2 cursor-pointer" onClick={() => setState(DEFAULTS)}>
            <RotateCcw className="h-3 w-3" />
          </Button>
        </div>
        <ColorRampSelectWithCustom
          ramps={colorRampsClassic}
          value={state.localDominanceColorRamp}
          onValueChange={(value) => setState({
            localDominanceColorRamp: value,
            localDominanceMin: undefined,
            localDominanceMax: undefined,
          })}
          anchorKey="slope-plantopo"
          customStops={customStops}
          customStopsDiscrete={isDiscrete}
        />
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label className="text-sm font-medium">Radius Annulus</Label>
          <span className="text-xs text-muted-foreground">
            {minRadius}–{maxRadius} px ≈ {formatMeters(minRadius * resM)}–{formatMeters(maxRadius * resM)}
          </span>
        </div>
        {/* Slider works in octaves (powers of two): each step doubles the radius
            and taps one level deeper into the tile pyramid. */}
        <MobileSlider
          sliderId="local-dominance:radius"
          min={OCTAVE_MIN}
          max={OCTAVE_MAX}
          step={1}
          value={[octaveOf(minRadius), octaveOf(maxRadius)]}
          onValueChange={([lo, hi]) => setOctaves(lo, hi)}
          className="w-full cursor-pointer"
        />
      </div>

      {isCustom ? (
        <CustomRampStopsEditor
          customStops={customStops}
          onStopsChange={(stops) => setState({ localDominanceCustomStops: stops })}
          isDiscrete={isDiscrete}
          onDiscreteChange={(discrete) => setState({ localDominanceCustomStopsDiscrete: discrete })}
        />
      ) : (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label className="text-sm font-medium">Local Dominance Range (°)</Label>
            {symmetric ? (
              <DraftBoundInput
                value={magnitude}
                onCommit={(v) => setState({ localDominanceMin: -Math.abs(v ?? 0), localDominanceMax: Math.abs(v ?? 0) })}
                className="h-6 py-1 px-1 w-14 text-xs text-right bg-transparent border rounded"
                step={0.5}
              />
            ) : (
              <div className="flex items-center gap-2">
                <DraftBoundInput
                  value={state.localDominanceMin ?? rampBounds.min}
                  onCommit={(v) => setState({ localDominanceMin: clampMinCommit(v, state.localDominanceMax ?? rampBounds.max) })}
                  className="h-6 py-1 px-1 w-12 text-xs text-right bg-transparent border rounded"
                  step={0.5}
                />
                <DraftBoundInput
                  value={state.localDominanceMax ?? rampBounds.max}
                  onCommit={(v) => setState({ localDominanceMax: clampMaxCommit(v, state.localDominanceMin ?? rampBounds.min) })}
                  className="h-6 py-1 px-1 w-12 text-xs text-right bg-transparent border rounded"
                  step={0.5}
                />
              </div>
            )}
          </div>
          {symmetric ? (
            <MobileSlider
              sliderId="local-dominance:range"
              // A symmetric magnitude of exactly 0 collapses min/max to the same
              // value (a degenerate, useless range) — floor it at the step instead.
              min={0.5}
              max={30}
              step={0.5}
              value={magnitude}
              onValueChange={(v) => setState({ localDominanceMin: -v, localDominanceMax: v })}
              className="w-full cursor-pointer"
            />
          ) : (
            <MobileSlider
              sliderId="local-dominance:range"
              min={-30}
              max={30}
              step={0.5}
              value={[state.localDominanceMin ?? rampBounds.min, state.localDominanceMax ?? rampBounds.max]}
              onValueChange={([min, max]) => setState({ localDominanceMin: Math.min(min, max), localDominanceMax: Math.max(min, max) })}
              className="w-full cursor-pointer"
            />
          )}
        </div>
      )}

      <div className="flex gap-2">
        {!isCustom && (
        <div className="flex flex-1 items-center gap-2">
          <Checkbox
            id="local-dominance-symmetric"
            checked={symmetric}
            onCheckedChange={(checked) => setState({ localDominanceSymmetric: checked === true })}
            className="cursor-pointer"
          />
          <Label htmlFor="local-dominance-symmetric" className="text-sm font-medium cursor-pointer">
            Symmetric Range
          </Label>
        </div>
        )}

        <div className="flex flex-1 items-center gap-2">
          <Checkbox
            id="local-dominance-invert-color-ramp"
            checked={state.localDominanceInvertColorRamp || false}
            onCheckedChange={(checked) => setState({ localDominanceInvertColorRamp: checked === true })}
            className="cursor-pointer"
          />
          <Label htmlFor="local-dominance-invert-color-ramp" className="text-sm font-medium cursor-pointer">
            Invert Ramp
          </Label>
        </div>
      </div>
    </div>
  )
}
