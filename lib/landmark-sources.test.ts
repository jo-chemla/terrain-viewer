// The merge of the landmark catalogs (lib/landmark-sources.ts) on hand-made models.
//   node scripts/test-lib.mjs lib/landmark-sources.test.ts   (offline)
import { test } from "node:test"
import { gzipSync } from "node:zlib"
import assert from "node:assert/strict"
import index from "./landmark-index.json"
import { createHash } from "node:crypto"
import { cellOf, codriverModels, decodeOutline, everyLandmarkCatalog, everyLandmarkCleared, everyLandmarkModels, LANDMARK_SOURCE_IDS, LANDMARK_SOURCES, landmarksCredit, landmarksFetch, landmarkSourceOf, MERGED_CATALOGUE_URL, mergeLandmarks, neighborsNear, openCitiesCatalog, samePlace, shareInside, type LandmarkAsset, type LandmarkSourceId } from "./landmark-sources"

// Near the equator a hundred-thousandth of a degree is 1.11 m both ways.
const M = 1 / 111319.49
const square = (x: number, y: number, size: number) => [[[[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]].map(([a, b]) => [a * M, b * M])]]

/** A model whose outline is a square of `size` metres, its corner at (x, y). `size` 0: it hides nothing, `reach` metres long. */
function model(id: string, x: number, y: number, size: number, reach = size, name = id): LandmarkAsset {
  const source = id.split(":")[0] as LandmarkSourceId
  const anchor: [number, number] = [(x + size / 2) * M, (y + size / 2) * M]
  const half = (reach / 2) * M
  return {
    id, source, revision: "1", name, anchor, minZoom: 15, detailZoom: 17, attribution: "", lods: { low: { url: "x", bytes: 1 } },
    bounds: [anchor[0] - half, anchor[1] - half, anchor[0] + half, anchor[1] + half],
    replacementFootprint: { type: "MultiPolygon", coordinates: size ? square(x, y, size) : [[[anchor, anchor, anchor, anchor]]] },
  }
}
const ids = (list: LandmarkAsset[]) => list.map((a) => a.id).sort()

test("shareInside: the part of one outline in another", () => {
  assert.equal(shareInside(square(0, 0, 10), square(0, 0, 20)), 1)
  assert.ok(Math.abs(shareInside(square(0, 0, 20), square(0, 0, 10)) - 0.25) < 0.03)
  assert.equal(shareInside(square(0, 0, 10), square(10, 0, 10)), 0) // a shared wall
})

test("one building in two catalogs is drawn once, from the preferred one, whatever the order given", () => {
  const list = [model("codriver:opera", 2, 1, 100), model("barrelman:opera", 1, 0, 100), model("open:opera", 0, 0, 100)]
  assert.deepEqual(ids(mergeLandmarks(list)), ["open:opera"])
  assert.deepEqual(ids(mergeLandmarks([...list].reverse())), ["open:opera"])
  assert.deepEqual(ids(mergeLandmarks(list.slice(0, 2))), ["barrelman:opera"])
  assert.deepEqual(ids(mergeLandmarks(list, ["codriver", "barrelman", "open"])), ["codriver:opera"])
})

test("neighbors stay, sharing a wall or a small overlap", () => {
  assert.deepEqual(ids(mergeLandmarks([model("open:a", 0, 0, 50), model("barrelman:b", 50, 0, 50), model("codriver:c", 0, 45, 50)])), ["barrelman:b", "codriver:c", "open:a"])
})

test("models of one catalog never push each other out", () => {
  assert.deepEqual(ids(mergeLandmarks([model("barrelman:center", 0, 0, 100), model("barrelman:tower", 20, 20, 30)])), ["barrelman:center", "barrelman:tower"])
})

test("a model of the whole place replaces the preferred model of a small part of it", () => {
  const whole = model("codriver:castle", 0, 0, 200)
  assert.deepEqual(ids(mergeLandmarks([model("barrelman:keep", 80, 80, 40), whole])), ["codriver:castle"])
  // Not when the part is most of it.
  assert.deepEqual(ids(mergeLandmarks([model("barrelman:keep", 20, 20, 150), whole])), ["barrelman:keep"])
})

test("a small model in the footprint of a preferred one is dropped", () => {
  assert.deepEqual(ids(mergeLandmarks([model("open:louvre", 0, 0, 300), model("codriver:pyramid", 100, 100, 35)])), ["open:louvre"])
})

test("bridges and statues hide no building: the same place by point, size or name", () => {
  assert.ok(samePlace(model("barrelman:bridge", 0, 0, 0, 1000), model("codriver:bridge", 60, 0, 0, 1100))) // 60 m apart, 1 km long
  assert.ok(!samePlace(model("barrelman:statue", 0, 0, 0, 8), model("codriver:fountain", 60, 0, 0, 10)))
  assert.ok(!samePlace(model("barrelman:statue", 0, 0, 0, 8), model("codriver:hall", 10, 0, 0, 200))) // a statue before a hall
  assert.ok(samePlace(model("barrelman:a", 0, 0, 0, 40, "Château d'Eau"), model("codriver:b", 100, 0, 0, 400, "chateau d’eau")))
  assert.ok(!samePlace(model("barrelman:a", 0, 0, 0, 40, "Water Tower"), model("codriver:b", 900, 0, 0, 400, "Water Tower")))
})

test("the index: outlines decode around their model", () => {
  const eiffel = decodeOutline(index.barrelman.outlines["eiffel-tower"])
  const [x, y] = eiffel[0][0][0]
  assert.ok(Math.abs(x - 2.2945) < 0.002 && Math.abs(y - 48.8583) < 0.002)
  assert.deepEqual(eiffel[0][0][0], eiffel[0][0].at(-1)) // closed
  for (const m of codriverModels(index.codriver)) {
    const [w, s, e, n] = m.bounds, pad = 1e-4
    for (const [outer] of decodeOutline(m.outline)) for (const [px, py] of outer) assert.ok(px > w - pad && px < e + pad && py > s - pad && py < n + pad, `${m.id}: ${px}, ${py}`)
  }
})

test("tiles: a model near an edge brings in the next tile", () => {
  const key = cellOf([2.3316, 48.872]) // Paris, zoom 12
  assert.equal(key, "2074/1408")
  const west = (2074 / 4096) * 360 - 180
  assert.deepEqual(neighborsNear(key, [[west + 0.04, 48.872]]), [])
  assert.deepEqual(neighborsNear(key, [[west + 0.001, 48.872]]), ["2073/1408"])
})

test("the merged catalog: both servers read once, duplicates gone, one of them down leaves the other", async () => {
  const real = globalThis.fetch
  const asked: string[] = []
  const raw = (id: string, dx: number) => ({ id, revision: "r", name: id, anchor: [2.3316 + dx, 48.872], bounds: [2.331 + dx, 48.8716, 2.3322 + dx, 48.8724], lods: { low: { url: `/models/${id}.glb`, bytes: 5, gzip: { url: `/models/${id}.glb.gz`, bytes: 2 } } }, osm: { id: 1 } })
  globalThis.fetch = (async (input: string) => {
    asked.push(input)
    const { host, pathname } = new URL(input)
    if (/latest|preview/.test(pathname)) return Response.json({ catalogue: "/c.json" })
    if (pathname === "/c.json") return host.startsWith("open") ? Response.json({ release: "o", maxHeightM: 330, index: { zoom: 12, template: "/i/{x}/{y}", occupied: ["2074/1408", "2074/1409"] } }) : Response.json({ release: "b", maxHeightM: 828, index: { zoom: 12, template: "/i/{x}/{y}", occupied: ["2074/1408", "1/1"] } })
    if (pathname === "/i/2074/1408") return Response.json({ assets: host.startsWith("open") ? [raw("opera", 0)] : [raw("opera-again", 0.00001), raw("new-one", 0.02)] })
    return new Response("", { status: 500 })
  }) as typeof fetch
  try {
    const failures: string[] = []
    const get = landmarksFetch(["barrelman", "open"], (_, source) => failures.push(source))
    const catalogue = await (await get(MERGED_CATALOGUE_URL)).json()
    assert.deepEqual(catalogue.index.occupied, ["2074/1408", "2074/1409", "1/1"])
    assert.equal(catalogue.maxHeightM, 330)
    const cell = (key: string) => { const [x, y] = key.split("/"); return get(catalogue.index.template.replace("{x}", x).replace("{y}", y)).then((r) => r.json()) }
    const { assets } = await cell("2074/1408") as { assets: LandmarkAsset[] }
    assert.deepEqual(ids(assets), ["barrelman:new-one", "open:opera"])
    const added = assets.find((a) => a.source === "barrelman")!
    assert.equal(added.lods.low.gzip?.url, "https://landmarks.barrelman.dev/models/new-one.glb.gz")
    // Newer than the index: its middle, not the whole rectangle.
    assert.ok(added.replacementFootprint.coordinates[0][0][0][0] > added.bounds[0])
    const before = asked.length
    const again = landmarksFetch(["open"])
    await again(MERGED_CATALOGUE_URL)
    assert.deepEqual(ids((await (await again(catalogue.index.template.replace("{x}", "2074").replace("{y}", "1408"))).json()).assets), ["open:opera"])
    assert.equal(asked.length, before) // another view, another choice: nothing asked again
    assert.deepEqual((await cell("1/1")).assets, [])
    assert.deepEqual(failures, ["barrelman"])
  } finally { globalThis.fetch = real }
})

async function withServer(serve: (url: URL, init?: RequestInit) => Response | Promise<Response>, run: () => Promise<void>) {
  const real = globalThis.fetch
  globalThis.fetch = (async (input: string, init?: RequestInit) => serve(new URL(input), init)) as typeof fetch
  try { await run() } finally { globalThis.fetch = real }
}

test("a slow tile: the others are drawn without it, and it never changes what was answered", async () => {
  // The catalogs are those the test above opened (kept for the page); this tile was not read there.
  let release = () => {}
  const held = new Promise<void>((done) => { release = done })
  await withServer((url) => (url.host.startsWith("open") && url.pathname === "/i/2074/1409" ? held.then(() => Response.json({ assets: [{ id: "notre-dame", name: "Notre-Dame de Paris", revision: "r", anchor: [2.34983, 48.8529], lods: { low: { url: "/l.glb", bytes: 5 } } }] })) : new Response("", { status: 500 })), async () => {
    const late: string[] = []
    const make = () => landmarksFetch(["open", "codriver"], (_, source) => late.push(source), 30)
    const get = make()
    const { index } = await (await get(MERGED_CATALOGUE_URL)).json() as { index: { occupied: string[] } }
    assert.ok(index.occupied.length > 100) // Codriver's, from the index
    const tile = async (from = get) => ids((await (await from("https://landmarks.terrain-viewer.invalid/cell/2074/1409")).json() as { assets: LandmarkAsset[] }).assets)
    const first = await tile()
    assert.ok(first.includes("codriver:paris-notre-dame"))
    release()
    await held
    assert.deepEqual(await tile(), first)
    assert.deepEqual(late, ["open"])
    // The next layer has both lists: the preferred one wins.
    const next = make()
    await next(MERGED_CATALOGUE_URL)
    const after = await tile(next)
    assert.ok(after.includes("open:notre-dame") && !after.includes("codriver:paris-notre-dame"))
  })
})

test("files named by their hash are read from the browser's own copy", async () => {
  const modes: Record<string, RequestCache | undefined> = {}
  await withServer((url, init) => { modes[url.pathname] = init?.cache; return new Response("") }, async () => {
    const get = landmarksFetch(["barrelman"]), hash = "a".repeat(64), { signal } = new AbortController()
    await get(`https://landmarks.barrelman.dev/models/x/${hash}/low.glb.gz`, { signal })
    await get("https://3d-assets.codriver.io/models/buildings/x-far.glb", { signal })
    assert.deepEqual(modes, { [`/models/x/${hash}/low.glb.gz`]: "force-cache", "/models/buildings/x-far.glb": undefined })
  })
})

test("the credit names the catalogs of the models drawn, and no other", () => {
  assert.equal(landmarksCredit([]), "")
  const codriver = landmarksCredit([{ id: "codriver:the-shard" }])
  assert.match(codriver, /Codriver/); assert.match(codriver, /licenses\/by\/4\.0/); assert.match(codriver, /OpenStreetMap.*ODbL/)
  assert.doesNotMatch(codriver, /Barrelman|Open Landmarks/)
  const eiffel = landmarksCredit([{ id: "open:eiffel-tower", attribution: "File:EiffelTower by Newcandle, CC-BY-SA-3.0; adapted by Open Landmarks. Contains © OpenStreetMap contributors, ODbL-1.0" }, { id: "open:cnit", attribution: "Open Landmarks; contains © OpenStreetMap contributors, ODbL-1.0; undefined" }])
  assert.match(eiffel, /Newcandle, CC-BY-SA-3\.0/)
  assert.equal(eiffel.match(/OpenStreetMap contributors/g)?.length, 1)
  assert.doesNotMatch(eiffel, /undefined/)
  assert.equal(landmarkSourceOf("barrelman:eiffel-tower")?.name, "Barrelman Landmarks")
  assert.deepEqual([...LANDMARK_SOURCE_IDS], ["open", "barrelman", "opencities", "codriver", "everylandmark"])
  assert.deepEqual(LANDMARK_SOURCES.map((s) => s.id), [...LANDMARK_SOURCE_IDS]) // one order, the list's and the rank's
  // EveryLandmark: its contributors and MIT with a link, a named author once, OpenStreetMap (the outline) once.
  const taj = landmarksCredit([{ id: "everylandmark:taj-mahal", attribution: "" }, { id: "everylandmark:eiffel-tower", attribution: "hpppxl (EveryLandmark)" }, { id: "everylandmark:flatiron", attribution: "hpppxl (EveryLandmark)" }])
  assert.match(taj, /everylandmark\.7mlstudio\.com.*EveryLandmark contributors.*LICENSE\.md.*MIT/)
  assert.equal(taj.match(/hpppxl/g)?.length, 1)
  assert.equal(taj.match(/OpenStreetMap contributors/g)?.length, 1)
  assert.doesNotMatch(taj, /Barrelman|Codriver|Open Landmarks/)
  // OpenCities: its own line, what each model states, OpenStreetMap once.
  const gherkin = landmarksCredit([{ id: "opencities:london/gherkin", attribution: "Boris Bikes, Altan Tutar and contributors (MIT), model by altanapps" }, { id: "opencities:london/shard", attribution: "Boris Bikes, Altan Tutar and contributors (MIT), model by altanapps" }])
  assert.match(gherkin, /opencities\.dev.*OpenCities.*ODbL 1\.0/)
  assert.equal(gherkin.match(/Boris Bikes/g)?.length, 1)
  assert.equal(gherkin.match(/OpenStreetMap contributors/g)?.length, 1)
})

// --- OpenCities: a list and a pack on the site itself ---------------------------------------

/** The site with (or without) the two built files; `ranges`: whether it honours Range. */
async function withSite(files: { list?: unknown; pack?: Uint8Array } | "page", ranges: boolean, run: (asked: string[]) => Promise<void>) {
  const real = globalThis.fetch, asked: string[] = []
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const range = new Headers(init?.headers).get("range")
    asked.push(`${input}${range ? ` ${range}` : ""}`)
    if (files === "page") return new Response("<!doctype html><title>the app</title>", { headers: { "content-type": "text/html" } })
    if (input === "/landmarks/opencities.json") return files.list ? Response.json(files.list) : new Response("", { status: 404 })
    if (input.startsWith("/landmarks/opencities.bin") && files.pack) {
      const [, from, to] = /bytes=(\d+)-(\d+)/.exec(range ?? "") ?? []
      return ranges && from ? new Response(files.pack.slice(Number(from), Number(to) + 1) as BodyInit, { status: 206 }) : new Response(files.pack as BodyInit)
    }
    return new Response("", { status: 404 })
  }) as typeof fetch
  try { await run(asked) } finally { globalThis.fetch = real }
}

test("OpenCities: without its files, or on a server that answers anything with the page, the catalog is empty", async () => {
  for (const site of [{}, "page"] as const) await withSite(site, true, async () => {
    const catalog = await openCitiesCatalog()
    assert.equal(catalog.occupied.size, 0)
    assert.deepEqual(await catalog.cell("2046/1362"), [])
  })
})

test("OpenCities: models are slices of one pack, with or without Range", async () => {
  const glbs = [new TextEncoder().encode("glTF the far gherkin"), new TextEncoder().encode("glTF the near gherkin, finer")]
  const zipped = glbs.map((g) => new Uint8Array(gzipSync(g)))
  const pack = new Uint8Array([...new Uint8Array(7), ...zipped[0], ...zipped[1]])
  const outline = codriverModels(index.codriver).find((m) => m.id === "london-the-gherkin" || /gherkin/.test(m.id))!
  const list = {
    commit: "e93776c5048ff446189f739bb720c229aaa8b8b8", pack: { bytes: pack.length, sha256: "ab".repeat(32) }, credits: ["Boris Bikes, Altan Tutar and contributors (MIT), model by altanapps"],
    models: [
      { id: "london/gherkin", name: "30 St Mary Axe (The Gherkin)", anchor: outline.anchor, bounds: outline.bounds, height: 180, far: [7, zipped[0].length, glbs[0].length], near: [7 + zipped[0].length, zipped[1].length, glbs[1].length], credit: 0, outline: outline.outline },
      { id: "warsaw/papal-cross-warsaw", name: "Papal Cross", anchor: [21.0128, 52.2412], bounds: [21.0127, 52.2411, 21.0129, 52.2413], height: 9, far: [7, zipped[0].length, glbs[0].length], credit: 0, outline: [] },
    ],
  }
  await withSite({ list, pack }, true, async (asked) => {
    const get = landmarksFetch(["opencities", "codriver"])
    const catalogue = await (await get(MERGED_CATALOGUE_URL)).json()
    const london = cellOf(outline.anchor as [number, number]), [x, y] = london.split("/")
    assert.ok(catalogue.index.occupied.includes(london) && catalogue.index.occupied.includes(cellOf([21.0128, 52.2412])))
    const { assets } = await (await get(catalogue.index.template.replace("{x}", x).replace("{y}", y))).json() as { assets: LandmarkAsset[] }
    // The same building in Codriver's list: OpenCities comes first, Codriver's Gherkin is not drawn.
    const gherkins = assets.filter((a) => /gherkin/i.test(a.id))
    assert.deepEqual(gherkins.map((a) => a.id), ["opencities:london/gherkin"])
    const [gherkin] = gherkins
    assert.equal(gherkin.detailZoom, 17)
    assert.equal(gherkin.lods.low.bytes, glbs[0].length)
    assert.equal(gherkin.attribution, list.credits[0])
    assert.equal(await (await get(gherkin.lods.low.url)).text(), "glTF the far gherkin")
    assert.equal(await (await get(gherkin.lods.detail!.url)).text(), "glTF the near gherkin, finer")
    assert.ok(asked.some((a) => a.endsWith(`bytes=7-${6 + zipped[0].length}`)))
    // A statue: one level of detail, and no building hidden.
    const [cross] = (await (await get(`https://landmarks.terrain-viewer.invalid/cell/${cellOf([21.0128, 52.2412])}`)).json() as { assets: LandmarkAsset[] }).assets
    assert.equal(cross.detailZoom, 99)
    assert.equal(cross.lods.detail, undefined)
    assert.deepEqual(cross.replacementFootprint.coordinates[0][0][0], [21.0128, 52.2412])
    // A server that sends the whole file whatever is asked: read once, both models right.
    await withSite({ list, pack }, false, async (again) => {
      const other = gherkin.lods.low.url.replace("abababababab", "cdcdcdcdcdcd"), finer = gherkin.lods.detail!.url.replace("abababababab", "cdcdcdcdcdcd")
      assert.equal(await (await get(other)).text(), "glTF the far gherkin")
      assert.equal(await (await get(finer)).text(), "glTF the near gherkin, finer")
      assert.equal(again.length, 1)
    })
    assert.equal((await get("https://landmarks.terrain-viewer.invalid/opencities/nothing.glb")).status, 404)
  })
})

test("OpenCities in the desktop app: the list and the pack come from the website, whole when a Range is refused", async () => {
  const glb = new TextEncoder().encode("glTF the papal cross"), zipped = new Uint8Array(gzipSync(glb))
  const list = { commit: "e93776c5048f", pack: { bytes: zipped.length, sha256: "ef".repeat(32) }, credits: ["OpenCities (MIT)"], models: [{ id: "warsaw/papal-cross-warsaw", name: "Papal Cross", anchor: [21.0128, 52.2412], bounds: [21.0127, 52.2411, 21.0129, 52.2413], height: 9, far: [0, zipped.length, glb.length], credit: 0, outline: [] }] }
  const real = globalThis.fetch, asked: string[] = [], scope = globalThis as { location?: unknown }
  const site = "https://terrain-viewer.iconem.com/landmarks/opencities"
  scope.location = { protocol: "views:" }
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const range = new Headers(init?.headers).get("range")
    asked.push(`${input}${range ? ` ${range}` : ""}`)
    if (input === `${site}.json`) return Response.json(list)
    if (input.startsWith(`${site}.bin`)) { if (range) throw new TypeError("Failed to fetch"); return new Response(zipped as BodyInit) }
    return new Response("", { status: 404 })
  }) as typeof fetch
  try {
    const catalog = await openCitiesCatalog()
    const [cross] = await catalog.cell(cellOf([21.0128, 52.2412]))
    const get = landmarksFetch(["opencities"])
    assert.equal(await (await get(cross.lods.low.url)).text(), "glTF the papal cross")
    assert.equal(await (await get(cross.lods.low.url)).text(), "glTF the papal cross")
    assert.deepEqual(asked, [`${site}.json`, `${site}.bin?v=efefefefefef bytes=0-${zipped.length - 1}`, `${site}.bin?v=efefefefefef`])
  } finally { globalThis.fetch = real; delete scope.location }
})

test("OpenCities in the full desktop app: its own copy by slices, the website's when that port is gone", async () => {
  const glbs = [new TextEncoder().encode("glTF the papal cross"), new TextEncoder().encode("glTF the papal cross, finer")]
  const zipped = glbs.map((g) => new Uint8Array(gzipSync(g))), pack = new Uint8Array([...zipped[0], ...zipped[1]])
  const model = { id: "warsaw/papal-cross-warsaw", name: "Papal Cross", anchor: [21.0128, 52.2412], bounds: [21.0127, 52.2411, 21.0129, 52.2413], height: 9, far: [0, zipped[0].length, glbs[0].length], near: [zipped[0].length, zipped[1].length, glbs[1].length], credit: 0, outline: [] }
  const list = { commit: "e93776c5048f", pack: { bytes: pack.length, sha256: "12".repeat(32) }, credits: ["OpenCities (MIT)"], models: [model] }
  const own = "http://127.0.0.1:50123/landmarks/opencities", site = "https://terrain-viewer.iconem.com/landmarks/opencities"
  const real = globalThis.fetch, asked: string[] = []
  const scope = globalThis as { location?: unknown; __electrobunSendToHost?: unknown; addEventListener?: unknown; removeEventListener?: unknown }
  const kept = { add: scope.addEventListener, remove: scope.removeEventListener }
  let heard: ((ev: unknown) => void) | null = null, port = true, sitePack = "12".repeat(32)
  scope.location = { protocol: "views:" }
  scope.addEventListener = (_: string, listener: (ev: unknown) => void) => { heard = listener }
  scope.removeEventListener = () => { heard = null }
  // The main process answers the page's question with an event.
  scope.__electrobunSendToHost = (message: { type: string }) => { if (message.type === "landmarks-local") queueMicrotask(() => heard?.({ detail: { url: "http://127.0.0.1:50123/landmarks/" } })) }
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const range = new Headers(init?.headers).get("range")
    asked.push(`${input}${range ? ` ${range}` : ""}`)
    const [, from, to] = /bytes=(\d+)-(\d+)/.exec(range ?? "") ?? []
    const slice = () => new Response(pack.slice(Number(from), Number(to) + 1) as BodyInit, { status: 206 })
    if (input.startsWith(own)) { if (!port) throw new TypeError("Failed to fetch"); return input === `${own}.json` ? Response.json(list) : slice() }
    if (input === `${site}.json`) return Response.json({ ...list, pack: { ...list.pack, sha256: sitePack } })
    if (input.startsWith(`${site}.bin`)) return slice()
    return new Response("", { status: 404 })
  }) as typeof fetch
  try {
    const [cross] = await (await openCitiesCatalog()).cell(cellOf([21.0128, 52.2412]))
    const get = landmarksFetch(["opencities"])
    assert.equal(await (await get(cross.lods.low.url)).text(), "glTF the papal cross")
    assert.deepEqual(asked, [`${own}.json`, `${own}.bin?v=121212121212 bytes=0-${zipped[0].length - 1}`])
    // The port is gone, and the website has another pack: nothing is read from it.
    port = false; sitePack = "34".repeat(32); asked.length = 0
    assert.equal((await get(cross.lods.detail!.url)).status, 502)
    assert.deepEqual(asked, [`${own}.bin?v=121212121212 bytes=${zipped[0].length}-${pack.length - 1}`, `${site}.json`])
  } finally {
    globalThis.fetch = real; delete scope.location; delete scope.__electrobunSendToHost
    scope.addEventListener = kept.add; scope.removeEventListener = kept.remove
  }
})

test("OpenCities in the full desktop app: the website's slice when the port is gone and the pack is the same", async () => {
  const glb = new TextEncoder().encode("glTF the mermaid"), zipped = new Uint8Array(gzipSync(glb))
  const list = { commit: "e93776c5048f", pack: { bytes: zipped.length, sha256: "56".repeat(32) }, credits: ["OpenCities (MIT)"], models: [{ id: "warsaw/mermaid", name: "Mermaid", anchor: [21.0128, 52.2412], bounds: [21.0127, 52.2411, 21.0129, 52.2413], height: 9, far: [0, zipped.length, glb.length], credit: 0, outline: [] }] }
  const own = "http://127.0.0.1:50123/landmarks/opencities", site = "https://terrain-viewer.iconem.com/landmarks/opencities"
  const real = globalThis.fetch, asked: string[] = [], scope = globalThis as { location?: unknown }
  let port = true
  scope.location = { protocol: "views:" } // the address of the app's own copy is remembered from the test above
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const range = new Headers(init?.headers).get("range")
    asked.push(`${input}${range ? ` ${range}` : ""}`)
    if (input.startsWith(own)) { if (!port) throw new TypeError("Failed to fetch"); return Response.json(list) }
    if (input === `${site}.json`) return Response.json(list)
    if (input.startsWith(`${site}.bin`)) return new Response(zipped as BodyInit, { status: 206 })
    return new Response("", { status: 404 })
  }) as typeof fetch
  try {
    const [mermaid] = await (await openCitiesCatalog()).cell(cellOf([21.0128, 52.2412]))
    port = false
    const get = landmarksFetch(["opencities"])
    assert.equal(await (await get(mermaid.lods.low.url)).text(), "glTF the mermaid")
    assert.equal(await (await get(mermaid.lods.low.url)).text(), "glTF the mermaid")
    const slice = `bin?v=565656565656 bytes=0-${zipped.length - 1}`
    assert.deepEqual(asked, [`${own}.json`, `${own}.${slice}`, `${site}.json`, `${site}.${slice}`, `${site}.${slice}`])
  } finally { globalThis.fetch = real; delete scope.location }
})

test("an outline of the very buildings replaced: small holes filled, the library's margin given back", async () => {
  const { withoutSmallHoles, withMarginBack } = await import("./landmark-sources")
  // 200 m by 200 m at the equator, a hole of 20 m by 20 m (400 m2) and one of 100 m by 100 m (10,000 m2).
  const d = 1 / 111319.49, square = (x: number, y: number, side: number) => [[x, y], [x + side, y], [x + side, y + side], [x, y + side], [x, y]].map(([a, b]) => [a * d, b * d])
  const outline = [[square(0, 0, 200), square(10, 10, 20), square(60, 60, 100)]]
  const filled = withoutSmallHoles(outline)
  assert.equal(filled[0].length, 2)
  assert.deepEqual(filled[0][1], outline[0][2])
  // The library's own shrinking (each corner 1.5 m toward the middle of its ring, a hole's away) undoes it.
  const shrink = (ring: number[][], by: number) => {
    const pts = ring.slice(0, -1), cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cy = pts.reduce((s, p) => s + p[1], 0) / pts.length
    return pts.map(([x, y]) => { const dist = Math.hypot(x - cx, y - cy) / d, f = (dist - by) / dist; return [cx + (x - cx) * f, cy + (y - cy) * f] })
  }
  const [[outer, hole]] = withMarginBack(filled)
  assert.ok(Math.abs(outer[0][0] / d + 1.5 / Math.SQRT2) < 0.01, "a corner is 1.5 m further out")
  shrink(outer, 1.5).forEach((p, i) => assert.ok(Math.hypot(p[0] - outline[0][0][i][0], p[1] - outline[0][0][i][1]) / d < 0.01))
  shrink(hole, -1.5).forEach((p, i) => assert.ok(Math.hypot(p[0] - outline[0][2][i][0], p[1] - outline[0][2][i][1]) / d < 0.01))
  // What hides nothing stays a point.
  assert.deepEqual(withMarginBack([[[[2, 3], [2, 3], [2, 3], [2, 3]]]]), [[[[2, 3], [2, 3], [2, 3], [2, 3]]]])
})

// --- EveryLandmark: rows of the index, files of a pinned commit, turned to their heading ------

/** A GLB of one triangle (positions, then as many normals), as EveryLandmark's are laid out. */
function oneTriangle(positions: number[]): Uint8Array {
  const json = {
    asset: { version: "2.0" }, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [10, 0, 2] }, { bufferView: 1, componentType: 5126, count: 3, type: "VEC3" }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 36 }], buffers: [{ byteLength: 72 }],
  }
  const text = new TextEncoder().encode(JSON.stringify(json)), padded = Math.ceil(text.length / 4) * 4
  const out = new Uint8Array(28 + padded + 72), view = new DataView(out.buffer)
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, out.length, true)
  view.setUint32(12, padded, true); view.setUint32(16, 0x4e4f534a, true)
  out.fill(0x20, 20, 20 + padded); out.set(text, 20)
  view.setUint32(20 + padded, 72, true); view.setUint32(24 + padded, 0x004e4942, true)
  ;[...positions, 0, 1, 0, 0, 1, 0, 0, 1, 0].forEach((v, i) => view.setFloat32(28 + padded + i * 4, v, true))
  return out
}
const firstCorner = (glb: ArrayBuffer) => { const view = new DataView(glb), at = 28 + view.getUint32(12, true); return [0, 4, 8].map((o) => view.getFloat32(at + o, true)) }

test("EveryLandmark: the index holds placed models only, each with its files' hashes and where its place comes from", () => {
  const part = index.everylandmark
  const models = everyLandmarkModels(part)
  assert.equal(models.length, part.count)
  assert.match(part.commit, /^[0-9a-f]{40}$/)
  assert.match(part.reviewBy, /^\d{4}-\d\d-\d\d$/)
  assert.match(part.tag, /^v\d+\.\d+\.\d+$/)
  assert.equal((part as { catalog?: string }).catalog, "https://everylandmark.7mlstudio.com/catalog.json")
  assert.equal(new Set(models.map((m) => m.id)).size, models.length)
  // Each with the catalog's revision and the day its rights review lapses: later than the build, none before the part's own first date.
  for (const m of models) {
    assert.ok(Number.isInteger(m.revision) && m.revision >= 1, `${m.id}: revision ${m.revision}`)
    assert.match(m.expires, /^\d{4}-\d\d-\d\d$/, m.id)
    assert.ok(m.expires > part.built && m.expires >= part.reviewBy, `${m.id}: ${m.expires}`)
  }
  assert.ok(models.some((m) => m.expires === part.reviewBy))
  for (const m of models) {
    const [w, s, e, n] = m.bounds
    assert.ok(m.anchor[0] > w && m.anchor[0] < e && m.anchor[1] > s && m.anchor[1] < n, `${m.id}: anchor in its bounds`)
    assert.ok(m.heading >= 0 && m.heading < 360 && m.height > 3 && m.height < 400, m.id)
    assert.ok(m.bytes[0] > 0 && m.bytes[0] <= m.bytes[1], `${m.id}: the far file is the lighter`)
    for (const hash of m.sha256) assert.match(hash, /^[0-9a-f]{64}$/)
    assert.ok(m.author, `${m.id}: an author`)
    assert.ok(m.confidence === "high" || m.confidence === "medium", `${m.id}: ${m.confidence}`) // an unsure one is left out, not drawn
    assert.match(m.placedBy, /(way|relation)\/\d+/, `${m.id}: placed on an outline of OpenStreetMap`)
    const pad = 1.5e-3 // the building mapped may be wider than the model: Tokyo Station's is, by 100 m
    assert.ok(m.outline.length > 0, m.id)
    for (const [outer] of decodeOutline(m.outline)) for (const [px, py] of outer) assert.ok(px > w - pad && px < e + pad && py > s - pad && py < n + pad, `${m.id}: ${px}, ${py}`)
  }
  // Not cleared for download in their ledger, or not placed with confidence: never in the index.
  for (const id of ["cn-tower", "parthenon", "gateway-arch", "stonehenge", "petra-treasury", "corner-tower", "heidelberg-castle", "sheikh-lotfollah-mosque"]) assert.ok(!models.some((m) => m.id === id), id)
  // A known feature settled these: the statue looks south-east, the Lincoln Memorial's steps are east.
  const heading = (id: string) => models.find((m) => m.id === id)!.heading
  assert.ok(Math.abs(heading("statue-of-liberty") - 332) < 10 && Math.abs(heading("lincoln-memorial") - 270) < 5)
})

const everyPart = (far: Uint8Array, hash = createHash("sha256").update(far).digest("hex"), expires: string | null = "2099-01-01") => ({
  tag: "v9", commit: "abcdef0123456789abcdef0123456789abcdef01", built: "2026-12-31", reviewBy: "2027-12-30", count: 1, authors: ["hpppxl", "EveryLandmark contributors"], fields: [],
  models: [["lighthouse", "A Lighthouse", [2.3, 48.85], 90, [2.2995, 48.8497, 2.3005, 48.8503], 40, [far.length, far.length], [hash, hash], 0, "high", "Q1 way/1", [], ...(expires === null ? [] : [1, expires])]],
}) as unknown as NonNullable<Parameters<typeof everyLandmarkCatalog>[0]>

test("EveryLandmark: a catalog of its own, far and near files, the author credited", async () => {
  const catalog = await everyLandmarkCatalog(everyPart(oneTriangle([10, 0, 0, 0, 0, 2, 0, 0, 0])))
  assert.equal(catalog.release, "everylandmark-v9"); assert.equal(catalog.maxHeightM, 40)
  const key = cellOf([2.3, 48.85])
  assert.deepEqual([...catalog.occupied], [key])
  const [asset] = await catalog.cell(key)
  assert.equal(asset.id, "everylandmark:lighthouse"); assert.equal(asset.source, "everylandmark"); assert.equal(asset.revision, "abcdef012345")
  assert.match(asset.lods.low.url, /\/everylandmark\/abcdef012345\/lighthouse\/far\.glb$/)
  assert.match(asset.lods.detail!.url, /\/lighthouse\/near\.glb$/)
  assert.equal(asset.detailZoom, 17)
  assert.equal(asset.attribution, "hpppxl (EveryLandmark)")
  assert.deepEqual(await catalog.cell("0/0"), [])
  assert.deepEqual([...(await everyLandmarkCatalog({ ...everyPart(new Uint8Array(4)), models: [] })).occupied], [])
})

test("EveryLandmark: a model whose rights review has lapsed is not drawn, nor one without a date", async () => {
  const file = oneTriangle([10, 0, 0, 0, 0, 2, 0, 0, 0]), hash = createHash("sha256").update(file).digest("hex"), key = cellOf([2.3, 48.85])
  const drawn = async (expires: string | null, today: string) => (await (await everyLandmarkCatalog(everyPart(file, hash, expires), today)).cell(key)).length
  assert.equal(await drawn("2027-12-30", "2027-01-01"), 1)
  assert.equal(await drawn("2027-12-30", "2027-12-29"), 1)
  assert.equal(await drawn("2027-12-30", "2027-12-30"), 0, "the catalog's own test: expires > today")
  assert.equal(await drawn("2027-12-30", "2028-03-01"), 0)
  assert.equal(await drawn(null, "2027-01-01"), 0, "a row of an index built before the date was recorded")
  // Nothing of it is left in the catalog: no occupied cell, no height.
  const lapsed = await everyLandmarkCatalog(everyPart(file, hash, "2027-12-30"), "2028-01-01")
  assert.deepEqual([...lapsed.occupied], []); assert.equal(lapsed.maxHeightM, 0)
  assert.equal(everyLandmarkCleared({ expires: "2027-12-31" }, "2027-12-30"), true)
  // Today's date when none is given: the committed index is drawn today.
  assert.ok((await everyLandmarkCatalog(index.everylandmark as unknown as NonNullable<Parameters<typeof everyLandmarkCatalog>[0]>)).occupied.size > 0)
})

test("EveryLandmark: when jsDelivr refuses a file, GitHub's copy of the same commit is asked, and held to the same hash", async () => {
  const file = oneTriangle([10, 0, 0, 0, 0, 2, 0, 0, 0])
  const asked: string[] = []
  let raw: Uint8Array = file
  const serve = (url: URL) => { asked.push(url.host); return url.host === "cdn.jsdelivr.net" ? new Response("Package size exceeded the configured limit of 50 MB.", { status: 403 }) : new Response(raw as BodyInit) }
  const get = landmarksFetch(["everylandmark"])
  await withServer(serve, async () => {
    const [asset] = await (await everyLandmarkCatalog(everyPart(file))).cell(cellOf([2.3, 48.85]))
    const res = await get(asset.lods.low.url)
    assert.equal(res.status, 200)
    assert.deepEqual(asked, ["cdn.jsdelivr.net", "raw.githubusercontent.com"])
    const [x, , z] = firstCorner(await res.arrayBuffer())
    assert.ok(Math.abs(x) < 1e-4 && Math.abs(z - 10) < 1e-4)
    raw = oneTriangle([11, 0, 0, 0, 0, 2, 0, 0, 0]) // not the file that was placed
    const warn = console.warn; console.warn = () => {}
    try { assert.equal((await get(asset.lods.low.url)).status, 502) } finally { console.warn = warn }
  })
})

test("EveryLandmark: a model is read at the pinned commit, checked against its manifest's hash, and turned to its heading", async () => {
  const file = oneTriangle([10, 0, 0, 0, 0, 2, 0, 0, 0]) // a corner 10 m east of the middle
  const asked: string[] = []
  const serve = (url: URL, init?: RequestInit) => { asked.push(`${url.href} ${init?.cache}`); return url.pathname.endsWith("far.glb") ? new Response(file as BodyInit) : new Response("", { status: 404 }) }
  const get = landmarksFetch(["everylandmark"])
  await withServer(serve, async () => {
    const [asset] = await (await everyLandmarkCatalog(everyPart(file))).cell(cellOf([2.3, 48.85]))
    const res = await get(asset.lods.low.url)
    assert.equal(res.status, 200); assert.equal(res.headers.get("content-type"), "model/gltf-binary")
    // Heading 90: what pointed east points south (+Z).
    const [x, y, z] = firstCorner(await res.arrayBuffer())
    assert.ok(Math.abs(x) < 1e-4 && y === 0 && Math.abs(z - 10) < 1e-4, `${x}, ${y}, ${z}`)
    assert.deepEqual(asked, ["https://cdn.jsdelivr.net/gh/AlbertAZ1992/every-landmark@abcdef0123456789abcdef0123456789abcdef01/models/lighthouse/far.glb force-cache"])
    assert.equal((await get(asset.lods.detail!.url)).status, 404) // their server's answer, passed on
    assert.equal((await get("https://landmarks.terrain-viewer.invalid/everylandmark/abcdef012345/unknown/far.glb")).status, 404)
    // Another file at that address than the one that was placed: refused, never drawn.
    const [changed] = await (await everyLandmarkCatalog(everyPart(file, "0".repeat(64)))).cell(cellOf([2.3, 48.85]))
    const warn = console.warn; console.warn = () => {}
    try { assert.equal((await get(changed.lods.low.url)).status, 502) } finally { console.warn = warn }
  })
})
