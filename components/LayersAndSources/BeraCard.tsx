import { useEffect, useState } from "react"
import { FileText } from "lucide-react"
import { Button } from "@/components/ui/button"
import { beraApiUrl, parseBera, type BeraSummary } from "@/lib/meteofrance"
import { mfFetch } from "@/lib/meteofrance-protocol"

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
  return (
    <div className="space-y-1 border-t pt-2 min-w-0" data-bera-card={massif}>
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
        <div className="space-y-1 max-h-56 overflow-y-auto pr-1 min-w-0" lang="fr">
          <p className="text-[10px] text-muted-foreground" lang="en">Issued {when(b.issued)}, valid until {when(b.validUntil)}</p>
          <p lang="en">
            <span className="text-muted-foreground">Level: </span>
            {b.levels.length ? b.levels.map((l) => `${l.level}${l.where ? ` ${where(l.where)}` : ""}`).join(", ") : b.maxLevel ?? "none"}
            {b.aspects.length > 0 && <><span className="text-muted-foreground"> · aspects: </span>{b.aspects.length === 8 ? "all" : b.aspects.join(" ")}</>}
          </p>
          {b.stabilityTitle && <p className="font-medium break-words">{b.stabilityTitle}</p>}
          {b.natural && <p className="break-words"><span className="text-muted-foreground">Départs spontanés : </span>{b.natural}</p>}
          {b.accidental && <p className="break-words"><span className="text-muted-foreground">Déclenchements skieurs : </span>{b.accidental}</p>}
          {(b.nextDay.maxLevel || b.nextDay.comment) && (
            <p className="break-words"><span className="text-muted-foreground" lang="en">Next day{b.nextDay.maxLevel ? ` (level ${b.nextDay.maxLevel})` : ""}: </span>{b.nextDay.comment || b.nextDay.text}</p>
          )}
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
      )}
    </div>
  )
}
