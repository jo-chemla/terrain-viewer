import { stateField, type AppState, type SetAppState } from "@/lib/app-state"
import type React from "react"
import { useCallback, useContext, useEffect, useMemo, useState } from "react"
import { useAtom } from "jotai"
import { Label } from "@/components/ui/label"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Calendar } from "@/components/ui/calendar"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { CalendarDays, Clock, ChevronDown } from "lucide-react"
import { MobileSlider, SectionIdContext, SegmentedToggle } from "./controls-components"
import { SphericalXYPad } from "./XYPad"
import { ColorAlphaSwatch } from "./color-picker"
import { useDebouncedState, useDebouncedLightDir } from "./use-debounced-state"
import { cn } from "@/lib/utils"
import { activeProjectConfigAtom } from "@/lib/settings-atoms"
import { solarPosition, inverseSunPosition, dayLength, formatDayOfYear, formatHour, dayOfYearToDate, dayOfYearFromDate } from "@/lib/solar-position"
import { utcOffsetHoursAt, utcInstantForDayOfYear } from "@/lib/timezone"

const SEG_WIDTH = "w-[200px]"

const wrap24 = (h: number) => ((h % 24) + 24) % 24

// Seasonal reference points for the day-of-year slider (non-leap 2026), so the
// physical meaning of a date is legible at a glance (winter = low sun, etc.).
const SEASON_TICKS = [
  { value: 79, label: "Spr" },  // ~Mar 20 equinox
  { value: 172, label: "Sum" }, // ~Jun 21 solstice
  { value: 265, label: "Aut" }, // ~Sep 22 equinox
  { value: 355, label: "Win" }, // ~Dec 21 solstice
]

// A slider row that (a) stays opaque while dragged as the rest of the panel
// fades, like SliderControl (a slider group, lib/slider-hold.ts), (b) shows an
// arbitrary formatted value string rather than value.toFixed, and (c) can
// render tick marks under the track. The Date/Time sliders share ONE sliderId
// with the XY pad below and with the whole LightDirectionControl - the group
// key - so that editing either day/time, or dragging the pad, keeps the whole
// control lit (mode, lights, sliders, pad and its caption).
const LightSlider: React.FC<{
  label: string; value: number; onChange: (v: number) => void
  min: number; max: number; step: number; sliderId: string
  displayValue: string; displayNode?: React.ReactNode; ticks?: { value: number; label?: string }[]
  // Rendered directly after the label, on the LEFT side of the row — e.g. the
  // compact UTC/Local switch sits here so the real formatted value can stay
  // pinned to the right via the row's own justify-between.
  labelExtra?: React.ReactNode
}> = ({ label, value, onChange, min, max, step, sliderId, displayValue, displayNode, ticks, labelExtra }) => {
  const sectionId = useContext(SectionIdContext)
  const id = `${sectionId}:${sliderId}`
  return (
    <div data-slider-group={sliderId} className="space-y-1">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Label className="text-sm">{label}</Label>
          {labelExtra}
        </div>
        {displayNode ?? <span className="text-sm text-muted-foreground tabular-nums">{displayValue}</span>}
      </div>
      <MobileSlider sliderId={id} value={value} onValueChange={(v) => onChange(v as number)} min={min} max={max} step={step} className="cursor-pointer" />
      {ticks && ticks.length > 0 && (
        <div className="relative h-3">
          {ticks.map((t) => {
            const pos = Math.min(1, Math.max(0, (t.value - min) / (max - min)))
            return (
              <div key={t.value} className="absolute flex flex-col items-center -translate-x-1/2" style={{ left: `${pos * 100}%` }}>
                <div className="w-px h-1 bg-muted-foreground/60" />
                {t.label && <span className="text-[9px] leading-none text-muted-foreground whitespace-nowrap">{t.label}</span>}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

// Mode toggle + XY pad for picking a compass light direction (azimuth +
// elevation), shared by Phong ("Lighting Effects" → Light Direction) and
// native Hillshade ("Illumination Azimuth and Elevation") — both ultimately
// drive the SAME state.illuminationDir/illuminationAlt fields, so they also
// share the same "Free vs Datetime" mode and day/time state (lightUseDatetime/
// lightDayOfYear/lightTimeOfDay) rather than each keeping an independent copy.
//
// "Free": drag the pad to set azimuth + elevation directly. No Date/Time
// sliders are shown, so the caption under the pad is the only place the
// back-solved closest-matching day/time shows up.
// "Datetime": a full bidirectional binding between the Date/Time sliders and
// the pad — moving a slider computes the matching sun azimuth/altitude
// forward via solarPosition() (see sunToIllum below) and updates the pad;
// dragging the pad instead back-solves the closest matching day/time via
// inverseSunPosition and updates the sliders. Both directions write into the
// SAME shared illuminationDir/illuminationAlt/lightDayOfYear/lightTimeOfDay
// fields, so whichever control the user touches last is the one "driving" —
// there's no separate read-only/write-only state to reconcile.
export const LightDirectionControl: React.FC<{
  state: AppState; setState: SetAppState
  sliderId: string
  debounceMs?: number
  padWidth?: number; padHeight?: number
  azimuthRange?: [number, number]; elevationRange?: [number, number]
  fixedAzimuth?: number | null; fixedElevation?: number | null
  // Granularity of the Time slider/popover — Hillshade/Phong default to
  // quarter-hour steps, but a precise tool (Sun Shadow Calculator) wants
  // real minute precision.
  timeStepMinutes?: number
  // Folds the XY pad behind a closed-by-default toggle — for callers where
  // the Date/Time sliders are the whole point (Sun Shadow Calculator) and
  // the pad is just a secondary visualization of the result.
  padFoldable?: boolean
  /** When true (Phong's Camera light anchor), azimuth is an offset from the
   *  camera heading rather than a compass direction — the pad ring shows
   *  screen-relative arrows instead of N/E/S/W. */
  cameraRelative?: boolean
  /** Phong only: the Lights 1 / 2 / 3 row, per-light colours and the extra
   *  pills on the pad (phongLightCount, phongLightNDir/Alt/Color). */
  multiLight?: boolean
  /** Dragging the pad keeps the whole section opaque (Hillshade), not only
   *  the pad and the Date/Time sliders. */
  holdWholeSection?: boolean
}> = ({
  state, setState, sliderId,
  debounceMs = 150,
  padWidth = 200, padHeight = 200,
  azimuthRange = [0, 360], elevationRange = [0, 90],
  fixedAzimuth = null, fixedElevation = null,
  timeStepMinutes = 15,
  padFoldable = false,
  cameraRelative = false,
  multiLight = false,
  holdWholeSection = false,
}) => {
  const [activeProjectConfig] = useAtom(activeProjectConfigAtom)
  // Project embeds can pin the light to Free mode ("lightDatetimeMode" in
  // hiddenSections): the Free/Datetime toggle row disappears and the control
  // behaves as Free even if the URL carries lightUseDatetime=true.
  const hideDatetimeMode = activeProjectConfig?.hiddenSections?.includes("lightDatetimeMode") ?? false
  const useDatetime = state.lightUseDatetime && !hideDatetimeMode
  // Expanded by default even when foldable — padFoldable only controls
  // whether the fold toggle exists at all, not the pad's initial visibility.
  const [showPad, setShowPad] = useState(true)

  // Granularity the Time slider/setter/popover all agree on — quarter-hour by
  // default (Hillshade/Phong), or down to real minutes for a precise caller.
  // Computed up front since both lightDir's inverse-lookup below and the
  // Date/Time setters further down need it.
  const stepsPerHour = 60 / timeStepMinutes

  // state.lightTimeOfDay ("uiHour") is displayed/edited in whichever clock
  // convention state.lightTimeMode picks — "utc" (raw UTC) or "local" (the
  // REAL civil clock at the viewport lat/lng, DST included — see
  // lib/timezone.ts). solarPosition() itself only understands true solar time
  // (solar noon = 12:00, a pure function of longitude — see solar-position.ts's
  // own header), so solarHourFromUi converts uiHour → solar hour right before
  // every sun-position computation; uiHourFromSolarHour is its inverse, used
  // to place the sunrise/sunset ticks (computed in solar time by dayLength)
  // onto the Time slider's own axis, and to rebase lightTimeOfDay across a
  // UTC↔Local toggle so flipping it changes units only, not the actual light.
  const solarHourFromUi = useCallback((day: number, uiHour: number) => {
    if (state.lightTimeMode === "utc") return wrap24(uiHour + state.lng / 15)
    const offsetH = utcOffsetHoursAt(state.lat, state.lng, utcInstantForDayOfYear(day))
    return wrap24(uiHour - offsetH + state.lng / 15)
  }, [state.lightTimeMode, state.lat, state.lng])

  const uiHourFromSolarHour = useCallback((day: number, solarHour: number, mode: "utc" | "local") => {
    if (mode === "utc") return wrap24(solarHour - state.lng / 15)
    const offsetH = utcOffsetHoursAt(state.lat, state.lng, utcInstantForDayOfYear(day))
    return wrap24(solarHour - state.lng / 15 + offsetH)
  }, [state.lat, state.lng])

  const [lightDir, setLightDir] = useDebouncedLightDir(
    state.illuminationDir, state.illuminationAlt,
    useCallback((v: { azimuthDeg: number; elevationDeg: number }) => {
      // A dragged direction isn't set FROM a date/time, but it still
      // corresponds — generically twice a year — to a real sun position.
      // Back-solve the closest matching day/time (see inverseSunPosition's
      // own doc comment for the two-solution/closest-match reasoning) and
      // write it alongside the direction itself, in BOTH modes: in Datetime
      // mode this is what keeps the Date/Time sliders in sync with a pad
      // drag (the other direction — sliders driving the pad — is sunToIllum
      // below), and in Free mode it's the only place the equivalent day/time
      // shows up at all (the caption below the pad).
      const inv = inverseSunPosition(state.lat, v.azimuthDeg, v.elevationDeg, state.lightDayOfYear)
      setState({
        illuminationDir: v.azimuthDeg,
        illuminationAlt: v.elevationDeg,
        lightDayOfYear: inv.dayOfYear,
        lightTimeOfDay: Math.round(uiHourFromSolarHour(inv.dayOfYear, inv.hourLocalSolar, state.lightTimeMode) * stepsPerHour) / stepsPerHour,
      })
    }, [setState, state.lat, state.lightDayOfYear, state.lightTimeMode, uiHourFromSolarHour, stepsPerHour]),
    debounceMs,
  )

  // sunToIllum computes the (azimuth, altitude) pair for a given day+uiHour so
  // the Date/Time setters can write the day/time AND the resulting light
  // direction in ONE setState — a single re-render / terrain re-drape instead
  // of two. Writing them separately (slider setState, then an effect
  // rewriting the light) was an "old/new/old/new" flicker in 3D/globe, where
  // each re-render triggers a full terrain re-drape.
  const sunToIllum = useCallback((day: number, uiHour: number) => {
    const s = solarPosition(state.lat, state.lng, day, solarHourFromUi(day, uiHour))
    return {
      illuminationDir: Math.round((((s.azimuth % 360) + 360) % 360) * 10) / 10,
      illuminationAlt: Math.round(Math.max(0, Math.min(90, s.altitude)) * 10) / 10,
    }
  }, [state.lat, state.lng, solarHourFromUi])

  const [dayOfYear, setDayOfYear] = useDebouncedState(
    state.lightDayOfYear,
    useCallback((v: number) => {
      const d = Math.round(v)
      setState({ lightDayOfYear: d, ...(state.lightUseDatetime ? sunToIllum(d, state.lightTimeOfDay) : {}) })
    }, [setState, sunToIllum, state.lightUseDatetime, state.lightTimeOfDay]),
    debounceMs,
  )
  const [timeOfDay, setTimeOfDay] = useDebouncedState(
    state.lightTimeOfDay,
    useCallback((v: number) => {
      const t = Math.round(v * stepsPerHour) / stepsPerHour
      setState({ lightTimeOfDay: t, ...(state.lightUseDatetime ? sunToIllum(state.lightDayOfYear, t) : {}) })
    }, [setState, sunToIllum, state.lightUseDatetime, state.lightDayOfYear, stepsPerHour]),
    debounceMs,
  )
  // For the hour/minute Select popover — timeOfDay is always a multiple of
  // timeStepMinutes (slider step + setTimeOfDay's own rounding both agree).
  // %24 folds the slider's reachable 24.0 (== 0:00, same instant) onto a
  // normal 0-23 hour.
  const timeHour = Math.floor(timeOfDay) % 24
  const timeMinute = Math.round((timeOfDay - Math.floor(timeOfDay)) * 60)
  const minuteOptions = useMemo(
    () => Array.from({ length: stepsPerHour }, (_, i) => i * timeStepMinutes),
    [stepsPerHour, timeStepMinutes],
  )

  const dayRange = useMemo(() => dayLength(state.lat, state.lightDayOfYear), [state.lat, state.lightDayOfYear])
  // Sunrise/sunset from dayRange are in true solar time — convert onto the
  // Time slider's own (uiHour) axis so the ticks line up with what the slider
  // actually displays.
  const sunTicks = useMemo(() => {
    if (dayRange.polarDay || dayRange.polarNight) return undefined
    const sunriseUi = uiHourFromSolarHour(state.lightDayOfYear, dayRange.sunrise, state.lightTimeMode)
    const sunsetUi = uiHourFromSolarHour(state.lightDayOfYear, dayRange.sunset, state.lightTimeMode)
    return [
      { value: sunriseUi, label: `↑${formatHour(sunriseUi)}` },
      { value: sunsetUi, label: `↓${formatHour(sunsetUi)}` },
    ]
  }, [dayRange, state.lightDayOfYear, state.lightTimeMode, uiHourFromSolarHour])
  // Catches the cases the setters don't: toggling datetime ON, and viewport
  // pans (lat/lng change the sun for the same day/time). For a day/time change
  // the setter already wrote the matching light, so the guard makes this a
  // no-op (no second render) rather than a fighting rewrite.
  useEffect(() => {
    if (!useDatetime) return
    const { illuminationDir: dir, illuminationAlt: alt } = sunToIllum(state.lightDayOfYear, state.lightTimeOfDay)
    if (Math.abs(dir - state.illuminationDir) > 0.05 || Math.abs(alt - state.illuminationAlt) > 0.05) {
      setState({ illuminationDir: dir, illuminationAlt: alt })
    }
  }, [useDatetime, sunToIllum, state.lightDayOfYear, state.lightTimeOfDay, state.illuminationDir, state.illuminationAlt, setState])

  // One slider group for the whole control, keyed by sliderId like the pad
  // and the Date/Time sliders inside it: any of them held keeps all of it
  // opaque while the rest of the panel fades (lib/slider-hold.ts).
  return (
    <div data-slider-group={sliderId} className="space-y-3">
      {!hideDatetimeMode && (
        <div className="flex items-center justify-between gap-2">
          <Label className="text-sm font-medium">Mode</Label>
          <SegmentedToggle
            className={SEG_WIDTH}
            value={state.lightUseDatetime ? "datetime" : "free"}
            onChange={(value) => setState({ lightUseDatetime: value === "datetime" })}
            options={[
              { value: "free", label: "Free", tooltip: "Drag the pad to set any light azimuth + elevation freely — the closest matching day/time is back-solved and shown below the pad." },
              { value: "datetime", label: "Datetime", tooltip: "Set the day + time with the sliders, or drag the pad directly — either one updates the other, using the viewport-center latitude/longitude." },
            ]}
          />
        </div>
      )}

      {multiLight && !useDatetime && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <Label className="text-sm font-medium">Lights</Label>
            <div className="flex items-center gap-1.5">
              {[1, 2, 3].slice(0, Math.min(3, Math.max(1, state.phongLightCount ?? 1))).map((i) => (
                <ColorAlphaSwatch key={i} color={stateField<string>(state, `phongLight${i}Color`) ?? "#ffffff"} onChange={(hex) => setState({ [`phongLight${i}Color`]: hex })} title={`Light ${i} colour`} size="h-6 w-6" />
              ))}
            </div>
            <SegmentedToggle
              className={SEG_WIDTH}
              value={String(Math.min(3, Math.max(1, state.phongLightCount ?? 1)))}
              onChange={(value) => setState({ phongLightCount: Number(value) })}
              options={[
                { value: "1", label: "1", tooltip: "One light: the app light, shared with hillshade and shadows." },
                { value: "2", label: "2", tooltip: "Two lights: the app light plus a second one with its own direction and colour, Phong only." },
                { value: "3", label: "3", tooltip: "Three lights, each with its own direction and colour, Phong only. Drag their pills on the pad." },
              ]}
            />
          </div>
        </div>
      )}

      {useDatetime && (
        <div className="space-y-3">
          {/* Day of year → calendar date, with seasonal tick marks. Shares
              `sliderId` with the Time slider and XY pad so editing any of
              them keeps the whole group lit (and dims everything else). */}
          <LightSlider
            label="Date"
            value={dayOfYear}
            onChange={setDayOfYear}
            min={1} max={365} step={1}
            sliderId={sliderId}
            displayValue={formatDayOfYear(dayOfYear)}
            displayNode={
              <Popover>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <PopoverTrigger
                        render={
                          <button type="button" className="inline-flex items-center gap-1 text-sm text-muted-foreground tabular-nums cursor-pointer hover:text-foreground">
                            {formatDayOfYear(dayOfYear)}
                            <CalendarDays className="h-3.5 w-3.5" />
                          </button>
                        }
                      />
                    }
                  />
                  <TooltipContent><p>Pick a date</p></TooltipContent>
                </Tooltip>
                <PopoverContent align="end" className="w-auto p-0">
                  <Calendar
                    mode="single"
                    selected={dayOfYearToDate(dayOfYear)}
                    defaultMonth={dayOfYearToDate(dayOfYear)}
                    onSelect={(d) => { if (d) setDayOfYear(dayOfYearFromDate(d)) }}
                    // Day-of-year (not a real calendar date — see dayOfYearToDate's
                    // fixed placeholder year) drives this, so the year in the
                    // month/year caption would be a meaningless constant. Month
                    // name only, matching formatDayOfYear's own month+day display.
                    formatters={{ formatCaption: (month) => month.toLocaleDateString("en-US", { month: "long" }) }}
                  />
                </PopoverContent>
              </Popover>
            }
            ticks={SEASON_TICKS}
          />
          {/* Ticked at the day's sunrise/sunset, converted onto whichever
              clock convention (UTC/Local) is currently selected. UTC vs Local
              is purely a display/input convention — the compact switch next
              to the "Time" label rebases timeOfDay on toggle so the actual
              light direction doesn't jump, see uiHourFromSolarHour above. */}
          <LightSlider
            label="Time"
            value={timeOfDay}
            onChange={setTimeOfDay}
            min={0} max={24} step={1 / stepsPerHour}
            sliderId={sliderId}
            displayValue={formatHour(timeOfDay)}
            displayNode={
              <Popover>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <PopoverTrigger
                        render={
                          <button type="button" className="inline-flex items-center gap-1 text-sm text-muted-foreground tabular-nums cursor-pointer hover:text-foreground">
                            {formatHour(timeOfDay)}
                            <Clock className="h-3.5 w-3.5" />
                          </button>
                        }
                      />
                    }
                  />
                  <TooltipContent><p>Pick a time</p></TooltipContent>
                </Tooltip>
                <PopoverContent align="end" className="w-auto p-2">
                  <div className="flex items-center gap-1">
                    <Select
                      value={String(timeHour)}
                      onValueChange={(v) => setTimeOfDay(Number(v) + timeMinute / 60)}
                      items={Object.fromEntries(Array.from({ length: 24 }, (_, h) => [String(h), String(h).padStart(2, "0")]))}
                    >
                      <SelectTrigger className="w-[68px] cursor-pointer"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {Array.from({ length: 24 }, (_, h) => (
                          <SelectItem key={h} value={String(h)}>{String(h).padStart(2, "0")}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <span className="text-sm text-muted-foreground">:</span>
                    <Select
                      value={String(timeMinute)}
                      onValueChange={(v) => setTimeOfDay(timeHour + Number(v) / 60)}
                      items={Object.fromEntries(minuteOptions.map((m) => [String(m), String(m).padStart(2, "0")]))}
                    >
                      <SelectTrigger className="w-[68px] cursor-pointer"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {minuteOptions.map((m) => (
                          <SelectItem key={m} value={String(m)}>{String(m).padStart(2, "0")}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </PopoverContent>
              </Popover>
            }
            ticks={sunTicks}
            labelExtra={
              <TooltipProvider>
                <div className="flex items-center gap-1.5">
                  <Tooltip>
                    <TooltipTrigger
                      delay={300}
                      render={<Label className="text-xs text-muted-foreground cursor-pointer">Local</Label>}
                    />
                    <TooltipContent className="text-xs max-w-xs">
                      Local: the real civil clock at the viewport latitude/longitude, including that location's own daylight-saving rules.<br />
                      UTC: reads UTC directly, independent of viewport location.
                    </TooltipContent>
                  </Tooltip>
                  <Switch
                    checked={state.lightTimeMode === "utc"}
                    onCheckedChange={(checked) => {
                      const mode = checked ? "utc" : "local"
                      const solarHour = solarHourFromUi(state.lightDayOfYear, state.lightTimeOfDay)
                      const rebasedUiHour = Math.round(uiHourFromSolarHour(state.lightDayOfYear, solarHour, mode) * stepsPerHour) / stepsPerHour
                      setState({ lightTimeMode: mode, lightTimeOfDay: rebasedUiHour })
                    }}
                    className="cursor-pointer"
                  />
                  <Label className="text-xs text-muted-foreground">UTC</Label>
                </div>
              </TooltipProvider>
            }
          />
        </div>
      )}

      {padFoldable && (
        <button
          type="button"
          onClick={() => setShowPad((v) => !v)}
          className="flex items-center justify-between gap-2 w-full cursor-pointer"
        >
          <Label className="text-sm font-medium cursor-pointer">Pad</Label>
          <ChevronDown className={cn("h-4 w-4 shrink-0 transition-transform", showPad && "rotate-180")} />
        </button>
      )}
      {/* Fully interactive in both modes now — dragging it always writes
          both the direction AND the back-solved day/time (see setLightDir
          above), so in Datetime mode a drag updates the Date/Time sliders
          in place rather than being a read-only display of them. Shares
          `sliderId` with the datetime sliders so it stays lit while either
          is being edited. Free mode still back-solves lightDayOfYear/
          lightTimeOfDay on every drag (setLightDir does this unconditionally)
          but deliberately doesn't surface it here — Free mode's whole point
          is an arbitrary direction with no date/time meaning attached, and a
          "closest match" caption for it reads as a real answer to a question
          nobody asked, not a helpful cross-reference. */}
      {showPad && (
        <div className="flex flex-col items-center gap-1">
          <SphericalXYPad
            width={padWidth}
            height={padHeight}
            azimuthRange={azimuthRange}
            elevationRange={elevationRange}
            sliderId={sliderId}
            holdWholeSection={holdWholeSection}
            value={lightDir}
            onChange={setLightDir}
            fixedAzimuth={fixedAzimuth}
            fixedElevation={fixedElevation}
            sunEnvelopeLat={useDatetime ? state.lat : undefined}
            // Headlamp mode: azimuth 0 = light from straight ahead (screen
            // top), 90 = from the right, etc. — arrows, not compass points.
            cardinalLabels={cameraRelative ? ["↑", "→", "↓", "←"] : undefined}
            // A white light keeps the default stroke (foreground), a coloured one its colour.
            pillColor={multiLight && (state.phongLightCount ?? 1) > 1 && !/^#f{6}$/i.test(state.phongLight1Color ?? "") ? state.phongLight1Color : undefined}
            extraPoints={multiLight && !useDatetime ? [2, 3].slice(0, Math.max(0, Math.min(3, state.phongLightCount ?? 1) - 1)).map((i) => ({
              azimuthDeg: stateField<number>(state, `phongLight${i}Dir`) ?? 45,
              elevationDeg: stateField<number>(state, `phongLight${i}Alt`) ?? 35,
              color: stateField<string>(state, `phongLight${i}Color`) ?? "#4a90d9",
              onChange: (v: { azimuthDeg: number; elevationDeg: number }) => setState({ [`phongLight${i}Dir`]: Math.round(v.azimuthDeg * 10) / 10, [`phongLight${i}Alt`]: Math.round(v.elevationDeg * 10) / 10 }),
            })) : undefined}
          />
        </div>
      )}
    </div>
  )
}
