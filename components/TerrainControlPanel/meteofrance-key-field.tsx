import { useState } from "react"
import { useAtom } from "jotai"
import { Label } from "@/components/ui/label"
import { Button } from "@/components/ui/button"
import { PasswordInput } from "./controls-components"
import { meteoFranceKeyAtom } from "@/lib/settings-atoms"
import { MF_KEY_PROBES, MF_PORTAL_URL, classifyProbe, retryProbe, type ProbeResult } from "@/lib/meteofrance"
import { MfBlockedError, mfFetch } from "@/lib/meteofrance-protocol"

const RESULT_TEXT: Record<ProbeResult, string> = {
  ok: "works",
  "bad-key": "key refused",
  "not-subscribed": "not subscribed",
  throttled: "over 50 a minute, try again later",
  blocked: "Météo-France's firewall is rate-limiting this browser, try again in 10 min or more",
  error: "Météo-France server error, try again",
}

/** One probe, asked a second time 2 s later when the first got a server
 *  error or no answer: a passing 5xx is not a key problem. */
async function runProbe(url: string, key: string): Promise<ProbeResult> {
  for (let attempt = 0; ; attempt++) {
    let result: ProbeResult
    try {
      const r = await mfFetch(url, undefined, key)
      result = classifyProbe(r.status, r.ok ? "" : await r.text().catch(() => ""), r.headers.get("content-type"))
    } catch (e) {
      result = e instanceof MfBlockedError ? "blocked" : "error"
    }
    if (!retryProbe(result) || attempt > 0) return result
    await new Promise((res) => setTimeout(res, 2000))
  }
}

/** Settings, API keys: the Météo-France key, where to get one, and a test
 *  that asks each API once (four requests, a fifth to six on a server error)
 *  whether the key opens it. One key covers every API its application was
 *  subscribed to when the key was generated. */
export function MeteoFranceKeyField() {
  const [key, setKey] = useAtom(meteoFranceKeyAtom)
  const [results, setResults] = useState<{ label: string; result: ProbeResult }[] | null>(null)
  const [testing, setTesting] = useState(false)
  const test = async () => {
    setTesting(true)
    setResults(null)
    const out = await Promise.all(MF_KEY_PROBES.map(async (p) => ({ label: p.label, result: await runProbe(p.url, key.trim()) })))
    setResults(out)
    setTesting(false)
  }
  return (
    <div className="space-y-2">
      <Label htmlFor="meteo-france-key">Météo-France API key</Label>
      {/* The flex child is a wrapper: PasswordInput's own root is a
          `div.relative` that a class on the input cannot widen. */}
      <div className="flex w-full items-center gap-2 min-w-0">
        <div className="flex-1 min-w-0">
          <PasswordInput id="meteo-france-key" value={key} onChange={(e: React.ChangeEvent<HTMLInputElement>) => { setKey(e.target.value); setResults(null) }} className="cursor-text w-full" />
        </div>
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
        Unlocks the AROME, AROME-PI and ARPEGE overlays of the Library (Snow, avalanche and weather: snow depth, snowfall, gusts, temperature, freezing level, precipitation now) and the day's full BERA in a French massif's avalanche card. Free: create an account on{" "}
        <a href={MF_PORTAL_URL} target="_blank" rel="noopener noreferrer" className="underline">portail-api.meteofrance.fr</a> and an application, <strong className="font-medium text-foreground">subscribe it to AROME, AROME-PI, ARPEGE and DonneesPubliquesBRA first, then generate its key</strong> (type "API Key"): one key opens every API the application was subscribed to when the key was made, so a key generated before a subscription does not include it (generate a new one). The longest validity offered is 94,672,800 s, three years. 50 requests a minute per API; the overlays fetch one picture per layer and forecast hour. Kept in this browser, sent only to Météo-France (in the request address, never in the page's). See{" "}
        <a href="/docs/features/snow-avalanche-weather/" target="_blank" rel="noopener noreferrer" className="underline">Snow, avalanche and weather</a>.
      </p>
    </div>
  )
}
