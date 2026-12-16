// Generates, from the app's own source:
//   src/generated/url-params.json  - every nuqs state parameter (with the
//                                    URL spelling), the instruction
//                                    parameters, and every localStorage-
//                                    backed jotai atom
//   public/openapi.json            - the same state + instruction parameters
//                                    as one GET operation, for the Scalar
//                                    reference page (dev/url-api)
// Run before `next dev` / `next build` (docs/package.json) and by hand with
// `pnpm run url-params` (root) when parameters change or before a release;
// both outputs are tracked in git, and the deploy workflow warns when they
// are stale. Plain regex over
// the files; an entry that does not fit the one-line
// `key: parseAsX(...).withDefault(...)` shape is skipped and counted.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Location-independent: run from the repo root (`pnpm run url-params`) and
// from docs/ by the docs scripts.
const DOCS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.resolve(DOCS, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const clip = (s, n = 200) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const firstSentence = (lines) => (lines.join(" ").split(/(?<=\.)\s/)[0] ?? "").trim();

// ── state parameters ──────────────────────────────────────────────────────
const viewer = read("components/TerrainViewer.tsx");
const start = viewer.indexOf("export const QUERY_STATE_PARSERS");
const block = viewer.slice(start, viewer.indexOf("\n}", start));
const urlKey = (k) => (/^source[A-H]$/.test(k) ? `terrainSource${k.slice(6)}` : k);
// Literal unions referenced by name (VIEW_MODES, APP_MODES, ...): resolved
// from a few known modules so the spec can list the allowed values.
const literalSources = ["lib/grid-layouts.ts", "components/TerrainViewer.tsx", "lib/settings-atoms.ts", "lib/terrain-types.ts", "lib/max-bounds.ts"].map(read).join("\n");
const literals = (name) => {
  // An inline literal (`["raster", "live"] as const`) loses its `as const`
  // first, or the last value reads `live" as const`.
  name = name.replace(/\s+as\s+const\s*$/, "");
  if (name.trim().startsWith("[")) return name.replace(/[\[\]]/g, "").split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
  if (!/^[A-Za-z0-9_]+$/.test(name.trim())) return null;
  name = name.trim();
  const m = new RegExp(`(?:export )?const ${name}(?:: [^=]+)? = \\[([^\\]]*)\\] as const`).exec(literalSources)
    ?? new RegExp(`(?:export )?const ${name}(?:: [^=]+)? = \\[([^\\]]*)\\]`).exec(literalSources);
  if (!m) return null;
  const values = m[1].split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
  // A union assembled from other arrays ("...STANDARD_BLEND_MODES") is not
  // resolved: listed as a free string rather than a wrong enum.
  return values.some((v) => v.startsWith("...")) ? null : values;
};

const params = [];
let skipped = 0;
let pending = [];
for (const raw of block.split("\n")) {
  let line = raw.trim();
  if (line.startsWith("//")) { pending.push(line.replace(/^\/\/\s?/, "")); continue; }
  // `key: parseAsX.withDefault(v), // note`: the note is the description
  // when no comment line precedes, and the rest parses as usual.
  const trail = /^([A-Za-z0-9_]+:\s*parseAs.*\),?)\s*\/\/\s?(.*)$/.exec(line);
  if (trail) { line = trail[1]; if (!pending.length) pending.push(trail[2]); }
  if (line === "") { pending = []; continue; }
  const m = /^([A-Za-z0-9_]+):\s*(parseAs[A-Za-z]+)(?:\(([^)]*)\))?(?:\.withDefault\((.*)\))?,?$/.exec(line);
  if (!m) { if (/^[A-Za-z0-9_]+:\s*parseAs/.test(line)) skipped++; continue; }
  const [, key, parser, arg, def] = m;
  let type = "string", enumValues = null, items = null;
  if (parser === "parseAsBoolean") type = "boolean";
  else if (parser === "parseAsFloat" || parser === "parseAsFloatPrecise") type = "number";
  else if (parser === "parseAsInteger") type = "integer";
  else if (parser === "parseAsStringLiteral") { enumValues = literals(arg); type = enumValues ? "enum" : "string"; }
  else if (parser === "parseAsArrayOf") { type = "array"; items = (arg ?? "parseAsString").replace("parseAs", "").toLowerCase(); }
  else if (parser === "parseAsCoverageOverlays") { type = "array"; items = "string"; }
  else if (parser === "parseAsColor") type = "color";
  else if (parser === "parseAsCustomRampStops") type = "ramp-stops";
  let defaultValue;
  try { defaultValue = def === undefined ? undefined : JSON.parse(def.replace(/'/g, '"')); } catch { defaultValue = def; }
  params.push({ key: urlKey(key), stateKey: key, type, items, enum: enumValues, default: defaultValue, defaultSource: def ?? "", note: clip(firstSentence(pending)) });
  pending = [];
}

// ── instruction parameters (hand-maintained: they are read ad hoc) ────────
const instructions = [
  { key: "project", type: "string", note: "A named preset from lib/projects.json: hidden panels, initial state, bundled sources." },
  { key: "terrainUrl", type: "string", note: "View A's terrain as a URL, registered under a fixed id (older form of terrainSourceA=https://…)." },
  { key: "basemapUrl", type: "string", note: "View A's basemap as a URL (older form of basemapSource=https://…)." },
  { key: "terrainType", type: "string", note: "Type of URL terrain sources (cog, terrarium, terrainrgb, wms-raw, tilejson …) instead of the {z} guess." },
  { key: "basemapType", type: "string", note: "Type of URL basemap sources (cog, tms, wms, wmts, tilejson) instead of the {z} guess." },
  { key: "viaTitiler", type: "boolean", note: "Route URL COGs through titiler (files not in Web Mercator)." },
  { key: "addSources", type: "array", items: "string", note: "Library entries (by id) made available in the BYOD lists without being selected." },
  { key: "addTerrainUrl", type: "array", items: "string", repeatable: true, note: "URL terrain sources made available without being selected (repeat the parameter)." },
  { key: "addBasemapUrl", type: "array", items: "string", repeatable: true, note: "URL basemaps made available without being selected (repeat the parameter)." },
  { key: "addOverlayUrl", type: "array", items: "string", repeatable: true, note: "URL overlays made available; overlayBasemapIds (state) turns overlays on." },
  { key: "openSections", type: "array", items: "string", note: "Sidebar sections expanded on load (general, terrainSource, hillshade, drawing …; savedViews opens Bookmarks on its Remote group)." },
  { key: "closeSections", type: "array", items: "string", note: "Sidebar sections collapsed on load." },
  { key: "hypsoRange", type: "string", note: "view: set Elevation Color's min and max once, on arrival, from the terrain the link opens on." },
  { key: "scrollTo", type: "string", note: "Section key (or element id, or lightDirection: the shadows' light pad, or savedViews: the Bookmarks Remote group) the side panel opens and scrolls to." },
  { key: "iteratorSort", type: "string", note: "Feature Iterator order: a numeric property, highest first (<property>:asc for lowest first)." },
  { key: "iteratorFilter", type: "string", note: "Feature Iterator filter: <property>:<value>, walks only the features with that value." },
  { key: "iteratorIndex", type: "integer", note: "Feature Iterator start: the n-th feature (1 = first) of the walked list. Starts the iterator (implies scrollTo=featureIterator)." },
  { key: "iteratorFeature", type: "string", note: "Feature Iterator start: <property>:<value>, or a bare feature id / id / name / title value. Starts the iterator; wins over iteratorIndex." },
  { key: "iteratorLayer", type: "string", note: "Feature Iterator layer: a drawing layer's name, id or drawingUrl (a layer kept in the browser counts). Starts the iterator; default the first drawingUrl layer." },
  { key: "startTour", type: "boolean", note: "Starts the product walkthrough." },
  { key: "bookmarksGallery", type: "boolean", note: "Opens the Bookmarks gallery modal on arrival." },
  { key: "openLibrary", type: "string", note: "terrain | basemap - opens that Library modal (the curated dataset list) on arrival." },
  { key: "openDialog", type: "string", note: "addTerrain | dataLayers - opens the terrain Add dataset dialog (bring your own data) or the Data layers gallery of every visualization mode on arrival." },
  { key: "timelineWindow", type: "string", note: "Two years or ISO dates, comma-separated (1984,2026) - the historical timeline opens zoomed to that window." },
  { key: "bookmarksUrl", type: "string", note: "A bookmarks JSON (the Bookmarks section's export format) fetched and merged into the visitor's bookmarks; pair with openSections=bookmarks." },
  { key: "view", type: "string", note: "at/<did or handle>/<rkey> - a saved view: one public record (com.iconem.terrainviewer.view) in its author's AT Protocol repository, read without an account; the address then becomes the full link the record stands for." },
];

// ── stored settings ───────────────────────────────────────────────────────
const atomFiles = ["lib/settings-atoms.ts", "lib/layout-constants.ts", "components/TerrainControlPanel/TerrainControlPanel.tsx", "components/TerrainControlPanel/TerraDrawSystem.tsx", "components/TerrainControlPanel/ShareSection.tsx", "components/TerrainControlPanel/bookmarks-section.tsx", "components/TerrainControlPanel/CameraUtilities.tsx"];
const atoms = [];
for (const file of atomFiles) {
  let src; try { src = read(file); } catch { continue; }
  const lines = src.split("\n");
  lines.forEach((raw, i) => {
    const m = /atomWithStorage(?:<[^>]*>)?\(\s*["']([A-Za-z0-9_-]+)["']\s*,\s*(.*?)(?:,\s*(?:undefined|embedSafeStorage|createJSONStorage).*)?\)\s*$/.exec(raw.trim());
    if (!m) return;
    const notes = [];
    for (let j = i - 1; j >= 0 && lines[j].trim().startsWith("//"); j--) notes.unshift(lines[j].trim().replace(/^\/\/\s?/, ""));
    atoms.push({ file, key: m[1], default: clip(m[2], 60), note: clip(firstSentence(notes)) });
  });
}

fs.mkdirSync(path.join(DOCS, "src/generated"), { recursive: true });
fs.writeFileSync(path.join(DOCS, "src/generated/url-params.json"), JSON.stringify({ skipped, params, instructions, atoms }, null, 2));

// ── OpenAPI ───────────────────────────────────────────────────────────────
const schemaOf = (p) => {
  if (p.type === "boolean") return { type: "boolean", default: p.default };
  if (p.type === "number") return { type: "number", default: p.default };
  if (p.type === "integer") return { type: "integer", default: p.default };
  if (p.type === "enum") return { type: "string", enum: p.enum, default: p.default };
  if (p.type === "array") return { type: "array", items: { type: p.items === "float" || p.items === "integer" ? "number" : "string" }, default: Array.isArray(p.default) ? p.default : [] };
  if (p.type === "color") return { type: "string", format: "color", default: p.default };
  return { type: "string", ...(typeof p.default === "string" ? { default: p.default } : {}) };
};
const toParam = (p, group) => ({
  name: p.key,
  in: "query",
  required: false,
  description: `${group}. ${p.note ?? ""}`.trim(),
  schema: schemaOf(p),
  ...(p.type === "array" ? { style: "form", explode: !!p.repeatable } : {}),
});
const openapi = {
  openapi: "3.1.0",
  info: {
    title: "terrain-viewer URL",
    version: "1",
    description: "Not an HTTP API: the viewer's URL. Every query parameter is state the app mirrors to the address bar (booleans, numbers, enums, lists) or an instruction read once on load. Lists are comma-separated unless marked repeatable.",
  },
  // Relative first: resolved against the docs' own origin, i.e. the same
  // deployment's app root, so a request from the reference page stays
  // same-origin (the app sends no CORS headers). The public deployments
  // follow for copy-pasting.
  servers: [
    { url: "/", description: "This deployment" },
    { url: "https://terrain-viewer.iconem.com", description: "terrain-viewer.iconem.com" },
    { url: "https://historical-satellite.iconem.com", description: "historical-satellite.iconem.com (historical mode)" },
  ],
  paths: {
    "/": {
      get: {
        summary: "Open the viewer",
        operationId: "openViewer",
        parameters: [...instructions.map((p) => toParam(p, "Instruction")), ...params.map((p) => toParam(p, "State"))],
        responses: { 200: { description: "The application page." } },
      },
    },
  },
};
fs.mkdirSync(path.join(DOCS, "public"), { recursive: true });
fs.writeFileSync(path.join(DOCS, "public/openapi.json"), JSON.stringify(openapi, null, 2));
console.log(`url-params: ${params.length} state (${skipped} skipped), ${instructions.length} instruction, ${atoms.length} stored`);
