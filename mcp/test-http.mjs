// The server as strangers reach it, over Streamable HTTP on a local port:
// stateless, CORS, health, the Host guard, the size and rate limits, marks
// by address, no private address read, logs without arguments. No network
// beyond this machine.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import http from "node:http"
import net from "node:net"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/client"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client"

const port = await new Promise((resolve) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => resolve(p)) }) })
const RATE = 40
const child = spawn(process.execPath, ["server.mjs"], {
  env: { ...process.env, PORT: String(port), TV_ALLOWED_HOSTS: "mcp.test", TV_PUBLIC_URL: "https://mcp.test", TV_RATE_PER_MIN: String(RATE), MARKS_DIR: mkdtempSync(join(tmpdir(), "tv-marks-test-")) },
  stdio: ["ignore", "inherit", "pipe"],
})
let log = ""
child.stderr.on("data", (d) => { log += d })
const base = `http://localhost:${port}`
const stop = () => { try { child.kill() } catch { } }
process.on("exit", stop)

/** One request, with any header (fetch refuses to set Host). */
const request = (path, { method = "GET", headers = {}, body, chunked = false } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: "127.0.0.1", port, path, method, headers: { host: `localhost:${port}`, ...(body !== undefined && !chunked ? { "content-length": Buffer.byteLength(body) } : {}), ...headers } }, (res) => {
    let text = ""; res.on("data", (d) => { text += d }); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }))
  })
  req.on("error", reject)
  if (body !== undefined) req.write(body)
  req.end()
})
const rpc = (method, params, id = 1) => JSON.stringify({ jsonrpc: "2.0", id, method, params })
const post = (body, headers = {}) => request("/mcp", { method: "POST", body, headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers } })

try {
  for (let i = 0; ; i++) {
    const up = await request("/healthz").catch(() => null)
    if (up?.status === 200) break
    if (i > 100 || child.exitCode !== null) throw new Error(`The server did not start:\n${log}`)
    await new Promise((r) => setTimeout(r, 200))
  }
  const health = await request("/healthz")
  const h = JSON.parse(health.text)
  assert.equal(h.status, "ok"); assert.equal(h.name, "terrain-viewer-mcp"); assert.match(h.version, /^\d+\.\d+\.\d+$/)
  assert.match((await request("/")).text, /Endpoint: \/mcp/)
  assert.equal((await request("/nope")).status, 404)

  // Stateless: initialize answers without a session, and a call needs none.
  const init = await post(rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } }))
  assert.equal(init.status, 200, init.text.slice(0, 200))
  assert.equal(init.headers["mcp-session-id"], undefined, "no session is opened")
  const list = await post(rpc("tools/list", {}), { "mcp-protocol-version": "2025-06-18" })
  assert.equal(list.status, 200, list.text.slice(0, 200))
  assert.ok(list.text.includes('"find_areas"') && list.text.includes('"mark_on_map"'))

  // The Host guard: only localhost and the public names.
  assert.equal((await post(rpc("tools/list", {}), { host: "evil.example" })).status, 403)
  assert.equal((await post(rpc("tools/list", {}), { host: "mcp.test" })).status, 200)

  // CORS: a public server answers pages of any origin, and says which headers they may send.
  const pre = await request("/mcp", { method: "OPTIONS", headers: { origin: "https://claude.ai", "access-control-request-method": "POST", "access-control-request-headers": "content-type, mcp-protocol-version" } })
  assert.equal(pre.status, 204); assert.equal(pre.headers["access-control-allow-origin"], "*")
  assert.match(pre.headers["access-control-allow-headers"], /mcp-protocol-version/); assert.match(pre.headers["access-control-allow-methods"], /POST/)
  assert.equal((await post(rpc("tools/list", {}), { origin: "https://claude.ai" })).headers["access-control-allow-origin"], "*")

  // Size: a declared megabyte and a half is refused, a body of unknown length too.
  assert.equal((await post(rpc("tools/list", { pad: "x".repeat(1.5 * 1024 * 1024) }))).status, 413)
  assert.equal((await request("/mcp", { method: "POST", chunked: true, body: rpc("tools/list", {}), headers: { "content-type": "application/json", "transfer-encoding": "chunked" } })).status, 411)
  assert.equal((await request("/marks/x.geojson", { method: "POST", body: "{}" })).status, 405)

  // A real client over Streamable HTTP.
  const client = new Client({ name: "tv-http-test", version: "0.0.0" })
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)))
  const { tools } = await client.listTools()
  assert.equal(tools.length, 15)
  const marked = await client.callTool({ name: "mark_on_map", arguments: { points: [{ lat: 45.9763, lng: 7.6586, label: "Matterhorn" }], title: "Summits" } })
  assert.ok(!marked.isError, JSON.stringify(marked.content))
  const sc = marked.structuredContent
  // The link names the marks at the server's public address, the GeoJSON packed in the address.
  assert.match(sc.marksUrl, /^https:\/\/mcp\.test\/marks\/Summits\.geojson\?d=[\w-]+$/)
  assert.ok(sc.url.includes(`drawingUrl=${encodeURIComponent(sc.marksUrl)}`) && sc.url.length < 7900, sc.url)
  assert.equal(sc.frameUrl, undefined)
  const served = await request(sc.marksUrl.replace("https://mcp.test", ""), { headers: { origin: "https://terrain-viewer.iconem.com" } })
  assert.equal(served.status, 200); assert.equal(served.headers["content-type"], "application/geo+json"); assert.equal(served.headers["access-control-allow-origin"], "*")
  assert.deepEqual(JSON.parse(served.text), sc.geojson)
  assert.equal((await request("/marks/x.geojson?d=AAAA")).status, 404)
  assert.equal((await request("/marks/x.geojson?id=000000000000000000000000")).status, 404)
  // The view may load them: the server's address is among the hosts the page declares.
  const page = (await client.readResource({ uri: "ui://terrain-viewer/view.html" })).contents[0]
  assert.ok(page._meta.ui.csp.connectDomains.includes("https://mcp.test"))

  // A public server reads public addresses only.
  for (const source of ["https://127.0.0.1/{z}/{x}/{y}.png", "https://localhost/{z}/{x}/{y}.png", "https://10.1.2.3/dem.tif", "https://[::1]/{z}/{x}/{y}.png", "https://metadata.internal/{z}/{x}/{y}.png"]) {
    const r = await client.callTool({ name: "elevation", arguments: { points: [{ lat: 1, lng: 1 }], sources: [source] } })
    assert.ok(r.isError && /is not public/.test(r.content[0].text), `${source}: ${JSON.stringify(r.content)}`)
  }
  const stac = await client.callTool({ name: "search_stac", arguments: { endpoint: "https://192.168.1.10/stac", lat: 1, lng: 1 } })
  assert.ok(stac.isError && /is not public/.test(stac.content[0].text))
  // An address inside marks is data, not something the server reads.
  const inert = await client.callTool({ name: "mark_on_map", arguments: { geojson: { type: "Feature", properties: { label: "see https://127.0.0.1/x" }, geometry: { type: "Point", coordinates: [1, 1] } } } })
  assert.ok(!inert.isError)
  await client.close()

  // One line a call: the tool, how long, whether it failed. No argument, no address of the caller.
  await new Promise((r) => setTimeout(r, 200))
  assert.match(log, /tool=mark_on_map ms=\d+ ok/); assert.match(log, /tool=elevation ms=\d+ error/)
  assert.ok(!/45\.97|7\.65|Matterhorn|Summits|127\.0\.0\.1|::1|10\.1\.2\.3/.test(log), `the log holds an argument or an address:\n${log}`)

  // The rate limit: past the allowance a client is told when to come back.
  const burst = await Promise.all(Array.from({ length: RATE + 15 }, () => post(rpc("tools/list", {}))))
  const limited = burst.filter((r) => r.status === 429)
  assert.ok(limited.length >= 10 && burst.some((r) => r.status === 200), `429s: ${limited.length}`)
  assert.ok(Number(limited[0].headers["retry-after"]) >= 1); assert.match(limited[0].text, /Too many requests: 40 a minute/)
  assert.equal((await request("/healthz")).status, 200, "health is not rate limited")
  console.log(`http: stateless, CORS, Host guard, 413 and 411, marks by address, private addresses refused, ${limited.length} of ${burst.length} requests limited, clean logs`)
  console.log("ok (http)")
} finally { stop() }
process.exit(0)
