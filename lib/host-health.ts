import { pushToast } from "@/components/ui/toast"

// An elevation server that is down (NOAA's whole map server answered 503 on
// 2026-12-16) leaves a blank map, and a browser reports it as a CORS error,
// which sends people looking in the wrong place. So: after a few tiles in a
// row that failed all their retries, with none that worked in between, say so,
// once per host.

// The notice's button: TerrainViewer knows which views read from the host and
// what to show instead.
type Fix = { label: string; onClick: () => void }
let fixFor: ((host: string) => Fix | undefined) | null = null
export function registerHostDownFix(fn: typeof fixFor): void { fixFor = fn }

const FAILURES_BEFORE_NOTICE = 3
const failures = new Map<string, number>()
const told = new Set<string>()

/** Records how a tile request to `host` ended, retries included. */
export function noteHostResult(host: string, ok: boolean, notify: typeof pushToast = pushToast): void {
  if (ok) { failures.set(host, 0); told.delete(host); return }
  const n = (failures.get(host) ?? 0) + 1
  failures.set(host, n)
  if (n < FAILURES_BEFORE_NOTICE || told.has(host)) return
  told.add(host)
  const offline = typeof navigator !== "undefined" && navigator.onLine === false
  notify({
    key: `host-down-${host}`,
    tone: "warn",
    title: offline ? "You are offline" : "Elevation server not answering",
    body: offline
      ? `The elevation of this source comes from ${host}, which needs a connection.`
      : `${host} is refusing this source's elevation, so the map stays blank. It is probably down: try again later, or use another terrain for now.`,
    duration: 15000,
    action: offline ? undefined : fixFor?.(host),
  })
}
