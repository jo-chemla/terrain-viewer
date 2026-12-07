// Registers `meteofrance://<layer>/{z}/{x}/{y}` (lib/meteofrance.ts) with
// MapLibre and the app's protocol registry, and holds the one fetch every
// Météo-France call goes through (tiles, capabilities, the BERA card, the key
// test): the `apikey` header from Settings, a 50-a-minute window per API, one
// retry after a 429. Imported for its side effect by MapSources.tsx: no
// request is made until a tile of the scheme is asked for.
//
// A tile: the layer's run and hour from GetCapabilities (kept CAPS_TTL_MS per
// service), then a GetMap in EPSG:4326 of the part of the tile inside the
// model's domain, resampled to Web Mercator rows. A tile outside the domain
// costs no request.
import { getDefaultStore } from "jotai"
import { registerProtocol } from "./protocol-registry"
import { meteoFranceKeyAtom } from "./settings-atoms"
import { toTileImage } from "./tile-image"
import {
  METEOFRANCE_SCHEME, MF_LAYERS, apiOf, createRateLimiter, getCapabilitiesUrl, getMapUrl, intersectBbox, layerDimensions,
  parseMeteoFranceUrl, partRequest, pickDims, resampleToMercator, tileBbox, type MfApi, type MfDims, type MfLayer,
} from "./meteofrance"

/** The size the entries declare (tileSize 512): fewer requests per view. */
const TILE = 512
const CAPS_TTL_MS = 10 * 60_000

const limiters = new Map<MfApi, ReturnType<typeof createRateLimiter>>()
const limiterOf = (api: MfApi) => {
  let l = limiters.get(api)
  if (!l) { l = createRateLimiter(); limiters.set(api, l) }
  return l
}

export const meteoFranceKey = (): string => getDefaultStore().get(meteoFranceKeyAtom).trim()

/** A Météo-France request with the key from Settings, inside the free tier's
 *  window for its API; one retry, 15 s later, after a 429. */
export async function mfFetch(url: string, signal?: AbortSignal, key = meteoFranceKey()): Promise<Response> {
  if (!key) throw new Error("Météo-France: no API key (Settings, API keys)")
  const api = (new URL(url).pathname.split("/")[2] ?? "") as MfApi
  for (let attempt = 0; ; attempt++) {
    await limiterOf(api)(signal)
    const r = await fetch(url, { headers: { apikey: key }, signal })
    if (r.status !== 429 || attempt > 0) return r
    await new Promise((res) => setTimeout(res, 15_000))
  }
}

const caps = new Map<string, { at: number; key: string; xml: Promise<string> }>()

function capabilities(service: string, key: string): Promise<string> {
  const hit = caps.get(service)
  if (hit && hit.key === key && Date.now() - hit.at < CAPS_TTL_MS) return hit.xml
  const xml = mfFetch(getCapabilitiesUrl(service), undefined, key).then((r) => {
    if (!r.ok) throw new Error(`Météo-France GetCapabilities: HTTP ${r.status}`)
    return r.text()
  })
  const entry = { at: Date.now(), key, xml }
  caps.set(service, entry)
  xml.catch(() => { if (caps.get(service) === entry) caps.delete(service) })
  return xml
}

/** The layer name and dimensions to ask for now; the bare name and the
 *  service's defaults when the capabilities do not answer or do not list it. */
async function resolve(layer: MfLayer, key: string): Promise<{ name: string; dims: MfDims }> {
  try {
    const found = layerDimensions(await capabilities(layer.service, key), layer.layer)
    if (found) return { name: found.name, dims: pickDims(found.dims, Date.now(), layer.elevation) }
  } catch (e) {
    if (/HTTP 40[13]/.test(String(e))) throw e
  }
  return { name: layer.layer, dims: layer.elevation !== undefined ? { elevation: String(layer.elevation) } : {} }
}

registerProtocol(METEOFRANCE_SCHEME, async (params, controller) => {
  const t = parseMeteoFranceUrl(params.url)
  if (!t) throw new Error(`meteofrance: bad address ${params.url.slice(0, 120)}`)
  const layer = MF_LAYERS[t.id]
  if (!layer) throw new Error(`meteofrance: unknown layer ${t.id}`)
  const key = meteoFranceKey()
  if (!key) throw new Error("meteofrance: needs a Météo-France API key (Settings, API keys)")
  const tile = tileBbox(t.z, t.x, t.y)
  const part = intersectBbox(tile, layer.bounds)
  if (!part) return { data: await toTileImage(new Uint8ClampedArray(TILE * TILE * 4), TILE) }
  const { name, dims } = await resolve(layer, key)
  const { bbox, width, height } = partRequest(tile, part, TILE)
  const r = await mfFetch(getMapUrl({ service: layer.service, layer: name, style: layer.style }, bbox, width, height, dims), controller.signal, key)
  if (!r.ok) throw new Error(`meteofrance ${apiOf(layer.service)}: HTTP ${r.status}`)
  const bmp = await createImageBitmap(await r.blob())
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!
  ctx.drawImage(bmp, 0, 0, width, height)
  bmp.close()
  const src = ctx.getImageData(0, 0, width, height).data
  return { data: await toTileImage(resampleToMercator(src, width, height, bbox, t.z, t.x, t.y, TILE), TILE) }
})
