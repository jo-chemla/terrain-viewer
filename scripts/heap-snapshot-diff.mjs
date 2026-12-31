// Compares two Chrome heap snapshots by class: count and self size deltas, and
// for the classes named with --paths, the shortest retaining path from the GC
// root of a few of the objects only the later snapshot has more of.
//
//   node --max-old-space-size=12000 scripts/heap-snapshot-diff.mjs a.heapsnapshot b.heapsnapshot [--top=40] [--paths=Class1,Class2] [--samples=3]
//
// Snapshots come from scripts/heap-per-cycle.mjs --snap=5,25. A snapshot is
// parsed by hand (a file is larger than one JavaScript string can be).
import { readFileSync } from "node:fs"

const args = process.argv.slice(2)
const files = args.filter((a) => !a.startsWith("--"))
const opt = (name, def) => (args.find((a) => a.startsWith(`--${name}=`)) ?? `--${name}=${def}`).slice(name.length + 3)
const top = Number(opt("top", 40))
const pathClasses = opt("paths", "").split(",").filter(Boolean)
const samples = Number(opt("samples", 3))
const maxDepth = Number(opt("depth", 40))

function load(file) {
  const buf = readFileSync(file)
  const find = (s, from = 0) => buf.indexOf(s, from)
  const metaStart = find('"snapshot":')
  const nodesKey = find('"nodes":[')
  const head = JSON.parse(buf.subarray(metaStart + 11, nodesKey).toString("utf8").replace(/,\s*$/, ""))
  const meta = head.meta
  const ints = (key, count) => {
    let i = find(`"${key}":[`) + key.length + 4
    const out = new Float64Array(count)
    let n = 0, v = 0, has = false
    for (; ; i++) {
      const c = buf[i]
      if (c >= 48 && c <= 57) { v = v * 10 + (c - 48); has = true }
      else { if (has) { out[n++] = v; v = 0; has = false } if (c === 93) break }
    }
    return { out, end: i }
  }
  const NF = meta.node_fields.length, EF = meta.edge_fields.length
  const nodes = ints("nodes", head.node_count * NF).out
  const edgesR = ints("edges", head.edge_count * EF)
  const sStart = find('"strings":[', edgesR.end) + 10
  const sEnd = buf.lastIndexOf("]")
  // The strings array can pass the string limit too: split it in pieces at `",\n"` borders.
  const strings = []
  let p = sStart + 1
  const CH = 64 * 1024 * 1024
  while (p < sEnd) {
    let q = Math.min(p + CH, sEnd)
    if (q < sEnd) {
      // move q to a safe border: a quote followed by a comma and a newline
      for (; q < sEnd; q++) if (buf[q] === 34 && buf[q + 1] === 44 && buf[q + 2] === 10 && buf[q - 1] !== 92) { q++; break }
    }
    const piece = buf.subarray(p, q).toString("utf8")
    for (const s of JSON.parse("[" + piece.replace(/,\s*$/, "") + "]")) strings.push(s)
    p = q + 1
  }
  const f = (name) => meta.node_fields.indexOf(name)
  const ef = (name) => meta.edge_fields.indexOf(name)
  return {
    file, meta, strings, nodes, edges: edgesR.out, NF, EF,
    nType: f("type"), nName: f("name"), nId: f("id"), nSelf: f("self_size"), nEdges: f("edge_count"),
    eType: ef("type"), eName: ef("name_or_index"), eTo: ef("to_node"),
    nodeTypes: meta.node_types[0], edgeTypes: meta.edge_types[0], count: head.node_count,
  }
}

function className(s, i) {
  const o = i * s.NF
  const type = s.nodeTypes[s.nodes[o + s.nType]]
  const name = s.strings[s.nodes[o + s.nName]]
  if (type === "object" || type === "native") return name
  if (type === "closure") return "(closure) " + name
  if (type === "string" || type === "concatenated string" || type === "sliced string") return "(string)"
  if (type === "code") return "(compiled code)"
  if (type === "array") return "(array) " + name
  if (type === "hidden") return "(system) " + name.replace(/ \/ .*/, "")
  return `(${type}) ${name}`.slice(0, 80)
}

function summary(s) {
  const by = new Map()
  let total = 0
  for (let i = 0; i < s.count; i++) {
    const c = className(s, i)
    const self = s.nodes[i * s.NF + s.nSelf]
    total += self
    const e = by.get(c) ?? { count: 0, self: 0 }
    e.count++; e.self += self
    by.set(c, e)
  }
  return { by, total }
}

const [a, b] = files.map(load)
const sa = summary(a), sb = summary(b)
const mb = (n) => (n / 1048576).toFixed(2)
console.log(`${a.file}: ${a.count} nodes, ${mb(sa.total)} MB\n${b.file}: ${b.count} nodes, ${mb(sb.total)} MB\ndelta ${mb(sb.total - sa.total)} MB\n`)
const rows = []
for (const [c, e] of sb.by) {
  const p = sa.by.get(c) ?? { count: 0, self: 0 }
  rows.push({ c, dCount: e.count - p.count, dSelf: e.self - p.self, count: e.count, self: e.self })
}
rows.sort((x, y) => y.dSelf - x.dSelf)
console.log("class".padEnd(60), "dCount".padStart(9), "dSelf MB".padStart(10), "count".padStart(9), "self MB".padStart(9))
for (const r of rows.slice(0, top)) console.log(r.c.slice(0, 60).padEnd(60), String(r.dCount).padStart(9), mb(r.dSelf).padStart(10), String(r.count).padStart(9), mb(r.self).padStart(9))
console.log("\nby count:")
for (const r of [...rows].sort((x, y) => y.dCount - x.dCount).slice(0, top)) console.log(r.c.slice(0, 60).padEnd(60), String(r.dCount).padStart(9), mb(r.dSelf).padStart(10), String(r.count).padStart(9), mb(r.self).padStart(9))

if (pathClasses.length) {
  // Objects new in b: ids are stable between snapshots of one page.
  const idsA = new Set()
  for (let i = 0; i < a.count; i++) idsA.add(a.nodes[i * a.NF + a.nId])
  const s = b
  // BFS from the root (node 0), skipping weak edges, recording the parent edge.
  const firstEdge = new Float64Array(s.count + 1)
  for (let i = 0, e = 0; i < s.count; i++) { firstEdge[i] = e; e += s.nodes[i * s.NF + s.nEdges] }
  firstEdge[s.count] = s.edges.length / s.EF
  const parent = new Int32Array(s.count).fill(-1)
  const parentEdge = new Int32Array(s.count).fill(-1)
  const depth = new Int32Array(s.count).fill(-1)
  const queue = new Int32Array(s.count)
  let qh = 0, qt = 0
  queue[qt++] = 0; depth[0] = 0
  const weak = s.edgeTypes.indexOf("weak"), shortcut = s.edgeTypes.indexOf("shortcut")
  while (qh < qt) {
    const n = queue[qh++]
    for (let e = firstEdge[n]; e < firstEdge[n + 1]; e++) {
      const t = s.edges[e * s.EF + s.eType]
      if (t === weak || t === shortcut) continue
      const to = s.edges[e * s.EF + s.eTo] / s.NF
      if (depth[to] !== -1) continue
      depth[to] = depth[n] + 1; parent[to] = n; parentEdge[to] = e
      queue[qt++] = to
    }
  }
  const edgeLabel = (e) => {
    const t = s.edgeTypes[s.edges[e * s.EF + s.eType]]
    const v = s.edges[e * s.EF + s.eName]
    return t === "element" || t === "hidden" ? `[${v}]` : `.${s.strings[v]}${t === "context" ? " (context)" : t === "internal" ? " (internal)" : ""}`
  }
  for (const cls of pathClasses) {
    console.log(`\n=== retaining paths: ${cls} (objects only in the later snapshot) ===`)
    const seen = new Map()
    let shown = 0, fresh = 0
    for (let i = 0; i < s.count; i++) {
      if (className(s, i) !== cls) continue
      if (idsA.has(s.nodes[i * s.NF + s.nId])) continue
      fresh++
      if (depth[i] === -1) continue
      const parts = []
      for (let n = i, d = 0; parent[n] !== -1 && d < maxDepth; n = parent[n], d++) parts.push(`${className(s, parent[n]).slice(0, 50)}${edgeLabel(parentEdge[n])}`)
      const key = parts.map((p) => p.replace(/\[\d+\]/g, "[i]")).join(" < ")
      seen.set(key, (seen.get(key) ?? 0) + 1)
      if (seen.get(key) === 1 && shown < samples * 4) { shown++; seen.set("\u0000" + key, parts.reverse().join("\n    -> ") + `\n    -> ${cls} (self ${s.nodes[i * s.NF + s.nSelf]})`) }
    }
    console.log(`${fresh} new objects`)
    const groups = [...seen].filter(([k]) => !k.startsWith("\u0000")).sort((x, y) => y[1] - x[1]).slice(0, samples)
    for (const [k, n] of groups) console.log(`\n  ${n} objects by this path:\n    ${seen.get("\u0000" + k) ?? k}`)
  }
}
