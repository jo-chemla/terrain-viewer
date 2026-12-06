import { useState } from "react"
import { useAtom } from "jotai"
import { Label } from "@/components/ui/label"
import { Button } from "@/components/ui/button"
import { PasswordInput } from "./controls-components"
import { meteoFranceKeyAtom } from "@/lib/settings-atoms"
import { MF_KEY_PROBES, MF_PORTAL_URL, classifyProbe, type ProbeResult } from "@/lib/meteofrance"
import { mfFetch } from "@/lib/meteofrance-protocol"

const RESULT_TEXT: Record<ProbeResult, string> = {
  ok: "works",
  "bad-key": "key refused",
  "not-subscribed": "not subscribed",
  throttled: "over 50 a minute, try again later",
  error: "service error",
}

/** Settings, API keys: the Météo-France key, where to get one, and a test
 *  that asks each API once (four requests) whether the key opens it. */
export function MeteoFranceKeyField() {
  const [key, setKey] = useAtom(meteoFranceKeyAtom)
  const [results, setResults] = useState<{ label: string; result: ProbeResult }[] | null>(null)
  const [testing, setTesting] = useState(false)
  const test = async () => {
    setTesting(true)
    setResults(null)
    const out = await Promise.all(MF_KEY_PROBES.map(async (p) => {
      try {
        const r = await mfFetch(p.url, undefined, key.trim())
        return { label: p.label, result: classifyProbe(r.status, r.ok ? "" : await r.text().catch(() => "")) }
      } catch {
        return { label: p.label, result: "error" as const }
      }
    }))
    setResults(out)
    setTesting(false)
  }
  return (
    <div className="space-y-2">
      <Label htmlFor="meteo-france-key">Météo-France API key</Label>
      <div className="flex items-center gap-2 min-w-0">
        <PasswordInput id="meteo-france-key" value={key} onChange={(e: React.ChangeEvent<HTMLInputElement>) => { setKey(e.target.value); setResults(null) }} className="cursor-text flex-1 min-w-0" />
        <Button variant="outline" size="sm" className="cursor-pointer shrink-0" disabled={!key.trim() || testing} onClick={test}>
          {testing ? "Testing…" : "Test"}
        </Button>
      </div>
      {results && (
        <ul className="text-xs space-y-0.5" data-meteofrance-test>
          {results.map((r) => (
            <li key={r.label} className={r.result === "ok" ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"}>
              {r.label}: {RESULT_TEXT[r.result]}
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">
        Unlocks the AROME, AROME-PI and ARPEGE overlays of the Library (Snow, avalanche and weather: snow depth, snowfall, gusts, freezing level, precipitation now) and the day's full BERA in a French massif's avalanche card. Free: create an account on{" "}
        <a href={MF_PORTAL_URL} target="_blank" rel="noopener noreferrer" className="underline">portail-api.meteofrance.fr</a>, subscribe an application to AROME, AROME-PI, ARPEGE and DonneesPubliquesBRA, then generate its key of the "API Key" type and paste it here. 50 requests a minute per API. Kept in this browser, sent only to Météo-France. See{" "}
        <a href="/docs/features/snow-avalanche-weather/" target="_blank" rel="noopener noreferrer" className="underline">Snow, avalanche and weather</a>.
      </p>
    </div>
  )
}
