// The "Coverage under the cursor" source picker as a tree that mirrors
// Sources Coverage (SourceInfoSection.tsx's CoverageOverlayPicker): Terrain,
// Basemaps · Static, Basemaps · Historical and the historical tree's own
// roots (historical-catalog-tree.tsx: post-crisis open data, community
// indexes, the national catalogs by continent and country, old maps, My STAC
// catalogs). Its leaves are the click list's source groups
// (CoverageHit.group, lib/coverage-results.ts coverageGroups); a group row
// holds only the leaves under it that this click found, and a group with
// none is left out.
import { CATALOG_ROOTS, CATALOG_ROOT_ORDER, ISO3_NAMES, TIMELINE_CATALOG_BY_ID } from "./timeline-catalogs"

export const COVERAGE_TREE_TERRAIN = "Terrain"
export const COVERAGE_TREE_STATIC = "Basemaps · Static"
export const COVERAGE_TREE_HISTORICAL = "Basemaps · Historical"
const OTHER = "Other sources"
/** Sources Coverage's "3D and LiDAR coverage" group (lib/coverage-overlays.ts
 *  key sources3d), parent of the 3D indexes, 3DTiled and OpenTopography. */
const SOURCES_3D = "3D and LiDAR coverage"
const NATIONAL_ROOT = CATALOG_ROOT_ORDER[2]
const TOP_ORDER = [COVERAGE_TREE_TERRAIN, COVERAGE_TREE_STATIC, COVERAGE_TREE_HISTORICAL, OTHER]

export interface CoverageSourceLeaf { key: string; label: string; count: number }
export interface CoverageTreeGroup { kind: "group"; id: string; label: string; children: CoverageTreeNode[]; count: number }
export interface CoverageTreeLeaf extends CoverageSourceLeaf { kind: "leaf" }
export type CoverageTreeNode = CoverageTreeGroup | CoverageTreeLeaf

/** Where a source group of the click list sits in Sources Coverage: the
 *  labels of the group rows above it, outermost first. */
export function coverageSourcePath(key: string): string[] {
  if (key === "mapterhorn" || key === "nationalLidar" || key === "library" || key === "yourTerrain") return [COVERAGE_TREE_TERRAIN]
  if (key.startsWith("3d:") || key === "tiled3d" || key === "opentopo" || key === "sources3d") return [COVERAGE_TREE_TERRAIN, SOURCES_3D]
  if (key === "eli" || key === "yourBasemaps" || key === "basemapLibrary") return [COVERAGE_TREE_STATIC]
  // QMS and Allmaps' footprints sit in the historical tree (COVERAGE_ONLY_ENTRIES).
  if (key === "qms") return [COVERAGE_TREE_HISTORICAL, CATALOG_ROOT_ORDER[1]]
  if (key === "allmaps") return [COVERAGE_TREE_HISTORICAL, CATALOG_ROOTS["Old maps"]]
  if (key.startsWith("catalog:")) {
    const def = TIMELINE_CATALOG_BY_ID[key.slice("catalog:".length)]
    if (!def) return [COVERAGE_TREE_HISTORICAL]
    const root = CATALOG_ROOTS[def.group] ?? NATIONAL_ROOT
    if (root !== NATIONAL_ROOT) return [COVERAGE_TREE_HISTORICAL, root]
    // The national catalogs: continent, then the country (none for a
    // worldwide or regionless one), as historical-catalog-tree.tsx nests them.
    const continent = def.continent ?? "Europe"
    const iso = def.iso3 || def.region || ""
    if (!iso || iso === "WLD") return [COVERAGE_TREE_HISTORICAL, root, continent]
    return [COVERAGE_TREE_HISTORICAL, root, continent, ISO3_NAMES[iso] ? `${iso} · ${ISO3_NAMES[iso]}` : iso]
  }
  return [OTHER]
}

const rank = (order: string[], label: string) => { const i = order.indexOf(label); return i < 0 ? order.length : i }

/** The tree of the click list's source groups. Group rows first, in Sources
 *  Coverage's order at the top and among the historical roots, else by
 *  name; leaves by name. A group's count sums its leaves'. */
export function coverageSourceTree(sources: CoverageSourceLeaf[]): CoverageTreeGroup[] {
  const top: CoverageTreeGroup = { kind: "group", id: "", label: "", children: [], count: 0 }
  for (const s of sources) {
    let node = top
    for (const label of coverageSourcePath(s.key)) {
      const id = node.id ? `${node.id}/${label}` : label
      let next = node.children.find((c): c is CoverageTreeGroup => c.kind === "group" && c.id === id)
      if (!next) { next = { kind: "group", id, label, children: [], count: 0 }; node.children.push(next) }
      node = next
    }
    node.children.push({ kind: "leaf", ...s })
  }
  const finish = (g: CoverageTreeGroup, depth: number): number => {
    const order = depth === 0 ? TOP_ORDER : g.label === COVERAGE_TREE_HISTORICAL ? CATALOG_ROOT_ORDER : []
    g.children.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "group" ? -1 : 1) || rank(order, a.label) - rank(order, b.label) || a.label.localeCompare(b.label))
    g.count = g.children.reduce((n, c) => n + (c.kind === "group" ? finish(c, depth + 1) : c.count), 0)
    return g.count
  }
  finish(top, 0)
  return top.children as CoverageTreeGroup[]
}

/** Every leaf key under a node. */
export const treeLeafKeys = (n: CoverageTreeNode): string[] => (n.kind === "leaf" ? [n.key] : n.children.flatMap(treeLeafKeys))

/** A group row's box: every leaf picked, some, or none. */
export function treeCheckState(n: CoverageTreeNode, picked: ReadonlySet<string>): "on" | "some" | "off" {
  const keys = treeLeafKeys(n)
  const on = keys.filter((k) => picked.has(k)).length
  return on === 0 ? "off" : on === keys.length ? "on" : "some"
}

/** The picks after a group row's box is pressed: all its leaves off when
 *  every one was on, else all on. */
export function toggleTreeGroup(n: CoverageTreeNode, picked: readonly string[]): string[] {
  const keys = treeLeafKeys(n)
  const set = new Set(picked)
  if (keys.every((k) => set.has(k))) return picked.filter((k) => !keys.includes(k))
  return [...picked, ...keys.filter((k) => !set.has(k))]
}

export interface CoverageTreeRow { node: CoverageTreeNode; depth: number }

/** The rows the list shows. Without a query: every group row, and the
 *  children of the open ones (`isOpen` by group id). With one: the leaves
 *  whose label (or a group above them) holds every word, each under its
 *  group rows, every group shown open. */
export function visibleTreeRows(tree: CoverageTreeGroup[], isOpen: (id: string) => boolean, query = ""): CoverageTreeRow[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const rows: CoverageTreeRow[] = []
  const walk = (n: CoverageTreeNode, depth: number, path: string): boolean => {
    if (n.kind === "leaf") {
      const text = `${path} ${n.label}`.toLowerCase()
      if (words.length && !words.every((w) => text.includes(w))) return false
      rows.push({ node: n, depth })
      return true
    }
    const at = rows.length
    rows.push({ node: n, depth })
    if (!words.length) {
      if (isOpen(n.id)) for (const c of n.children) walk(c, depth + 1, "")
      return true
    }
    let any = false
    for (const c of n.children) any = walk(c, depth + 1, `${path} ${n.label}`) || any
    if (!any) rows.splice(at, 1)
    return any
  }
  for (const g of tree) walk(g, 0, "")
  return rows
}
