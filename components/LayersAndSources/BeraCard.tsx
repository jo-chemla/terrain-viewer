import { useEffect, useState } from "react"
import { ArrowDownRight, ArrowRight, ArrowUpRight, FileText } from "lucide-react"
import { Button } from "@/components/ui/button"
import { beraApiUrl, parseBera, type BeraSummary } from "@/lib/meteofrance"
import { mfFetch } from "@/lib/meteofrance-protocol"
import { DANGER_SCALE } from "@/lib/vector-join"
import { Tip } from "@/components/ui/tooltip"

// The day's BERA of a French massif, read from Météo-France's keyed API
// (DonneesPubliquesBRA) when a key is set: shown in the massif's card of the
// avalanche danger overlay, under the EAWS level. The text is Météo-France's,
// in French. One request per massif, kept KEEP_MS: the free tier is 50 a
// minute and a bulletin changes once a day.

const KEEP_MS = 30 * 60_000
const kept = new Map<number, { at: number; bera: Promise<BeraSummary> }>()

function loadBera(massif: number): Promise<BeraSummary> {
  const hit = kept.get(massif)
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.bera
  const bera = mfFetch(beraApiUrl(massif, "xml")).then(async (r) => {
    if (r.status === 403) throw new Error("the key is not subscribed to DonneesPubliquesBRA")
    if (r.status === 401) throw new Error("the key was refused")
    if (r.status === 404) throw new Error("no bulletin for this massif today (out of season?)")
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const b = parseBera(await r.text())
    if (!b) throw new Error("the answer is not a bulletin")
    return b
  })
  const entry = { at: Date.now(), bera }
  kept.set(massif, entry)
  bera.catch(() => { if (kept.get(massif) === entry) kept.delete(massif) })
  return bera
}

/** "<2700" → "below 2700 m". */
const where = (s: string) => (/^<\s*(\d+)$/.test(s) ? `below ${s.replace(/\D/g, "")} m` : /^>\s*(\d+)$/.test(s) ? `above ${s.replace(/\D/g, "")} m` : s)
const when = (s: string) => {
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? s : d.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
}
const dayOf = (s: string) => {
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" })
}

const LEVEL_COLOR = new Map(DANGER_SCALE.map((d) => [Number(d.level), d.color]))
const LEVEL_WORD = new Map(DANGER_SCALE.map((d) => [Number(d.level), d.word]))

/** The European danger level as a colored square with its number. */
function LevelBadge({ level }: { level: number }) {
  return (
    <Tip content={`Level ${level}${LEVEL_WORD.has(level) ? `, ${LEVEL_WORD.get(level)}` : ""}`}><span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-sm border border-black/30 px-0.5 text-[10px] font-bold leading-none"
      style={{ background: LEVEL_COLOR.get(level) ?? "transparent", color: level >= 5 ? "#fff" : "#000" }}>
      {level}
    </span></Tip>
  )
}

const ROSE = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]

/** The eight aspects as a compass rose, the bulletin's marked in the color of
 *  the day's highest level: the slopes where the danger is. */
function AspectRose({ aspects, level }: { aspects: string[]; level: number | null }) {
  const on = new Set(aspects)
  const fill = (level && LEVEL_COLOR.get(level)) || "#f59e0b"
  const r = 20, c = 24
  const pt = (deg: number, rr: number) => [c + rr * Math.sin((deg * Math.PI) / 180), c - rr * Math.cos((deg * Math.PI) / 180)].map((v) => v.toFixed(2)).join(" ")
  return (
    <svg viewBox="0 0 48 48" className="h-14 w-14 shrink-0" role="img" aria-label={aspects.length ? `Aspects at risk: ${aspects.join(", ")}` : "No aspect singled out"}>
      {ROSE.map((a, i) => {
        const a0 = i * 45 - 22.5, a1 = i * 45 + 22.5
        return (
          <path key={a} d={`M ${c} ${c} L ${pt(a0, r)} A ${r} ${r} 0 0 1 ${pt(a1, r)} Z`}
            fill={on.has(a) ? fill : "currentColor"} fillOpacity={on.has(a) ? 1 : 0.08}
            stroke="currentColor" strokeOpacity={0.35} strokeWidth={0.6}><title>{a}</title></path>
        )
      })}
      <circle cx={c} cy={c} r={4} className="fill-popover" stroke="currentColor" strokeOpacity={0.35} strokeWidth={0.6} />
      <text x={c} y={3.2} textAnchor="middle" dominantBaseline="hanging" fontSize={6} fontWeight={700} fill="currentColor">N</text>
    </svg>
  )
}

/** Opens the day's PDF: the window is opened on the click (a popup blocker
 *  lets that through), then pointed at the PDF once it has arrived. */
async function openPdf(massif: number): Promise<string | null> {
  const w = window.open("about:blank", "_blank")
  try {
    const r = await mfFetch(beraApiUrl(massif, "pdf"))
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const url = URL.createObjectURL(new Blob([await r.arrayBuffer()], { type: "application/pdf" }))
    if (w) w.location.href = url
    else { const a = document.createElement("a"); a.href = url; a.download = `BERA-${massif}.pdf`; a.click() }
    setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000)
    return null
  } catch (e) {
    w?.close()
    return `The PDF did not load: ${e instanceof Error ? e.message : e}`
  }
}

export function BeraCard({ massif, fallbackUrl }: { massif: number; fallbackUrl?: string }) {
  const [state, setState] = useState<{ bera?: BeraSummary; error?: string }>({})
  const [pdfError, setPdfError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    setState({})
    loadBera(massif).then((bera) => live && setState({ bera }), (e) => live && setState({ error: e instanceof Error ? e.message : String(e) }))
    return () => { live = false }
  }, [massif])
  const b = state.bera
  // Highest band first, as on the mountain.
  const levels = b ? (b.levels.length > 1 ? [...b.levels].reverse() : b.levels) : []
  const today = b?.maxLevel ?? null, next = b?.nextDay.maxLevel ?? null
  const trend = today !== null && next !== null ? (next > today ? { icon: ArrowUpRight, word: "rising" } : next < today ? { icon: ArrowDownRight, word: "falling" } : { icon: ArrowRight, word: "steady" }) : null
  return (
    <div className="space-y-1.5 border-t pt-2 min-w-0" data-bera-card={massif}>
      <div className="flex items-center gap-2 min-w-0">
        <p className="flex-1 min-w-0 font-semibold truncate">Today's BERA (Météo-France)</p>
        <Button variant="outline" size="sm" className="h-6 px-2 text-xs cursor-pointer bg-transparent shrink-0" onClick={async () => { setPdfError(null); setPdfError(await openPdf(massif)) }}>
          <FileText className="h-3.5 w-3.5" /> PDF
        </Button>
      </div>
      {pdfError && <p className="text-amber-700 dark:text-amber-400 break-words">{pdfError}</p>}
      {!b && !state.error && <p className="text-muted-foreground">Loading the bulletin…</p>}
      {state.error && (
        <p className="text-muted-foreground break-words">
          Not loaded: {state.error}.{fallbackUrl && <> Read it on <a href={fallbackUrl} target="_blank" rel="noopener noreferrer" className="underline">meteofrance.com</a>.</>}
        </p>
      )}
      {b && (
        <>
          <p className="text-[10px] text-muted-foreground">Issued {when(b.issued)}, valid until {when(b.validUntil)}</p>
          {/* Where: the slopes and the elevations at risk. */}
          <div className="flex items-start gap-2 rounded-md border bg-muted/30 p-1.5 min-w-0" data-bera-where>
            <AspectRose aspects={b.aspects} level={today} />
            <div className="flex-1 min-w-0 space-y-0.5">
              {levels.length ? levels.map((l, i) => (
                <p key={i} className="flex items-center gap-1.5 min-w-0">
                  <LevelBadge level={l.level} />
                  <span className="min-w-0 break-words">
                    {l.where ? where(l.where) : "all elevations"}
                    {l.evolution && l.evolution !== l.level && <span className="text-muted-foreground"> → {l.evolution} later in the day</span>}
                  </span>
                </p>
              )) : today !== null && <p className="flex items-center gap-1.5"><LevelBadge level={today} /> all elevations</p>}
              <p className="min-w-0 break-words">
                <span className="text-muted-foreground">Aspects: </span>
                {b.aspects.length === 8 ? "all" : b.aspects.length ? b.aspects.join(" ") : "none singled out"}
              </p>
              {b.aspectsComment && <p className="break-words" lang="fr">{b.aspectsComment}</p>}
              {b.problems.length > 0 && <p className="min-w-0 break-words"><span className="text-muted-foreground">Problems: </span>{b.problems.join(" · ")}</p>}
            </div>
          </div>
          {/* The next day: level and trend. */}
          {(next !== null || b.nextDay.comment || b.nextDay.text) && (
            <div className="rounded-md border bg-muted/30 p-1.5 space-y-0.5 min-w-0" data-bera-next-day>
              <p className="flex items-center gap-1.5 font-medium min-w-0">
                <span className="min-w-0 truncate">{dayOf(b.nextDay.date) ? `Tomorrow, ${dayOf(b.nextDay.date)}` : "Next day"}</span>
                {next !== null && <LevelBadge level={next} />}
                {trend && <span className="inline-flex items-center gap-0.5 text-muted-foreground shrink-0"><trend.icon className="h-3.5 w-3.5" />{trend.word}</span>}
              </p>
              {(b.nextDay.comment || b.nextDay.text) && <p className="whitespace-pre-line break-words" lang="fr">{b.nextDay.comment || b.nextDay.text}</p>}
            </div>
          )}
          <div className="space-y-1 max-h-44 overflow-y-auto pr-1 min-w-0" lang="fr">
            {b.riskComment && <p className="break-words">{b.riskComment}</p>}
            {b.stabilityTitle && <p className="font-medium break-words">{b.stabilityTitle}</p>}
            {b.natural && <p className="break-words"><span className="text-muted-foreground">Départs spontanés : </span>{b.natural}</p>}
            {b.accidental && <p className="break-words"><span className="text-muted-foreground">Déclenchements skieurs : </span>{b.accidental}</p>}
            {b.snowDepth.length > 0 && (
              <p lang="en"><span className="text-muted-foreground">Snow depth N / S: </span>{b.snowDepth.map((d) => `${d.altitude} m ${d.north}/${d.south} cm`).join(", ")}
                {(b.snowLimit.north || b.snowLimit.south) && <span className="text-muted-foreground"> · snow from {b.snowLimit.north ?? "?"} m N, {b.snowLimit.south ?? "?"} m S</span>}
              </p>
            )}
            {b.freezingLevel.length > 0 && (
              <p lang="en"><span className="text-muted-foreground">0 °C isotherm: </span>{Math.min(...b.freezingLevel.map((f) => f.metres))}–{Math.max(...b.freezingLevel.map((f) => f.metres))} m</p>
            )}
            {(b.stabilityText || b.snowQuality) && (
              <details>
                <summary className="cursor-pointer text-muted-foreground" lang="en">Full text</summary>
                <p className="whitespace-pre-line break-words">{b.stabilityText}</p>
                {b.snowQuality && <p className="whitespace-pre-line break-words mt-1">{b.snowQuality}</p>}
              </details>
            )}
          </div>
        </>
      )}
    </div>
  )
}
