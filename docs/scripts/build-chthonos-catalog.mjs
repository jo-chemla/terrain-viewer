#!/usr/bin/env node
// The CHTHONOS catalogue (267 rows, Michael Sechrest) as the page's data file
// and its pictures.
//
//   cd tile-server && pnpm install && PORT=3400 pnpm start     # in another shell
//   node docs/scripts/build-chthonos-catalog.mjs --tiles http://localhost:3400
//
// Reads the author's public catalogue file (never the 1.6 GB repository),
// picks for each row the finest bare-earth terrain the Library has there,
// draws one picture per row that has fine lidar, and writes:
//
//   docs/src/generated/chthonos-catalog.json            (tracked)
//   docs/public/screenshots/chthonos/catalog/<id>.webp  (on the docs-media release)
//
// The terrain source of a row is picked here, not by hand:
//   1. every Library terrain source that is a bare-earth model, at 2 m or
//      finer, whose bounds hold the point, the smallest bounds first (a
//      country's own lidar before a neighbour's whose rectangle overlaps);
//      then the default source (Mapterhorn) where its best grid in that
//      country is 2 m or finer;
//   2. the first of them that really has data there: the slope of the box is
//      asked as values, and the share of cells with a slope counted (a source
//      without data answers a flat zero). A source that fills the box wins
//      over one with holes, and one whose service answers a blank panel for
//      a mode is passed over;
//   3. none: the row has only the world grids (15 to 30 m), and no picture.
//
// One request at a time: IGN's and the Environment Agency's services return
// holes or refusals when several run together. `--keep` reuses the rows and
// pictures of the last run; `--only CHT-FR-020,CHT-NL-003` redoes some.
// Our own one-line readings are in chthonos-readings.json, written by hand
// after looking at each picture.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LRM, SLOPE, SVF } from './chthonos-views.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const requireTiles = createRequire(path.join(root, 'tile-server/package.json'));
const sharp = requireTiles('sharp');
const { fromArrayBuffer } = requireTiles('geotiff');

const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf(`--${name}`); return i < 0 ? undefined : args[i + 1]; };
const TILES = arg('tiles') ?? 'http://localhost:3400';
const CSV = arg('csv') ?? 'https://raw.githubusercontent.com/mjsechrest2/chthonos-archaeological-forensics/main/docs/data/chthonos_ironclad_catalog.csv';
const ONLY = arg('only')?.split(',');
const KEEP = args.includes('--keep');
const OUT = path.join(root, 'docs/src/generated/chthonos-catalog.json');
const PICS = path.join(root, 'docs/public/screenshots/chthonos/catalog');
const PANEL = 420;
// Panels are drawn at 0.4 m a pixel, then reduced: the local relief model's
// radius is in pixels, so its scale on the ground must not change with the box.
const DRAW_M_PER_PX = 0.4;
const MIN_VALID = 0.6;
const FULL = 0.97;

function parseCsv(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += ch; }
    else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows;
  return body.filter((r) => r.length === head.length).map((r) => Object.fromEntries(head.map((k, i) => [k, r[i]])));
}

// What the author worked from, by his "theater".
const DATA = {
  MENA_ARID: 'Satellite images and radar',
  NETHERLANDS_AHN4: 'AHN4 lidar, 0.5 m',
  FRANCE_LIDAR_HD: 'IGN LiDAR HD, 0.5 m',
  UK_ENGLAND_LIDAR: 'Environment Agency lidar, 1 m',
  WALES_LIDAR_1M: 'Welsh Government lidar, 1 m',
  SCOTLAND_LIDAR_1M: 'Scottish Government lidar, 1 m',
  GERMANY_NRW_DGM: 'Geobasis NRW DGM1, 1 m',
  US_3DEP_LIDAR: 'USGS 3DEP lidar, 1 m',
  ESTONIA_MAAAMET_1M: 'Maa-amet lidar, 1 m',
  SWITZERLAND_ALTI3D: 'swissALTI3D, 0.5 m',
  BELGIUM_FLANDERS_DHMV: 'Flanders DHMV II, 1 m',
};
const ISO3 = { France: 'FRA', Netherlands: 'NLD', Germany: 'DEU', 'United Kingdom': 'GBR', 'United Kingdom (Wales)': 'GBR', 'Scotland (UK)': 'GBR', 'United States': 'USA', Estonia: 'EST', Switzerland: 'CHE', Belgium: 'BEL', Jordan: 'JOR', 'Saudi Arabia': 'SAU' };
const KINDS = { arid_stone_enclosure: 'Stone enclosure', desert_kite: 'Desert kite', barrow_mound: 'Barrow mound', annular_ringwork: 'Ringwork', rectilinear_enclosure: 'Rectilinear enclosure' };
const num = (s) => (s === '' || s == null ? null : Number(s));
const round = (v) => (v == null ? null : Math.round(v));

const library = JSON.parse(fs.readFileSync(path.join(root, 'tile-server/generated/library.json'), 'utf8'));
const NOT_BARE_EARTH = /DSM|nDSM|DOM\b|surface|bathy|Difference|change|Canopy|Buildings|mesh/i;
const area = (b) => (b[2] - b[0]) * (b[3] - b[1]);
function candidates(row) {
  const fine = library.terrain
    .filter((s) => s.bounds && s.resolutionM != null && s.resolutionM <= 2 && !NOT_BARE_EARTH.test(s.name) && !s.apiKey)
    .filter((s) => row.lng >= s.bounds[0] && row.lat >= s.bounds[1] && row.lng <= s.bounds[2] && row.lat <= s.bounds[3])
    .sort((a, b) => area(a.bounds) - area(b.bounds) || a.resolutionM - b.resolutionM)
    .map((s) => ({ id: s.id, name: s.name.split(' - ').slice(0, 2).join(' - '), resolutionM: s.resolutionM }));
  const best = library.mapterhornBestResolutionM?.[ISO3[row.country]];
  if (best != null && best <= 2) fine.push({ id: 'mapterhorn', name: `Mapterhorn (default source), ${best} m there`, resolutionM: best });
  return fine;
}

function bboxOf(row, metres) {
  const dy = metres / 2 / 111320, dx = metres / 2 / (111320 * Math.cos((row.lat * Math.PI) / 180));
  return [row.lng - dx, row.lat - dy, row.lng + dx, row.lat + dy].map((v) => v.toFixed(6)).join(',');
}
async function get(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(240_000) });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return Buffer.from(await r.arrayBuffer());
}
// The share of cells that have a slope: a source with no data there answers zeros.
async function validShare(src, row, metres, px) {
  const buf = await get(`${TILES}/bbox/${bboxOf(row, metres)}/${px}x${px}.tif?terrainSource=${src}&modes=slope`);
  const image = await (await fromArrayBuffer(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))).getImage();
  const [values] = await image.readRasters();
  let ok = 0;
  for (const v of values) if (Number.isFinite(v) && v > 0) ok++;
  return ok / values.length;
}

const PANELS = [
  { label: 'Hillshade from several directions, with slope', query: `modes=hillshade,slope&hillshadeMethod=aspect-multidir&slopeColorRamp=${SLOPE.ramp}&slopeMaxDegrees=${SLOPE.max}&slopeOpacity=${SLOPE.opacity}` },
  { label: `Local relief, ±${LRM.max} m`, query: `modes=lrm&lrmRadius=${LRM.radius}&lrmMin=${LRM.min}&lrmMax=${LRM.max}` },
  { label: 'Sky-view factor', query: `modes=svf&svfRadius=${SVF.radius}&svfMin=${SVF.min}` },
];
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
async function picture(src, row, metres, file) {
  const gap = 4, bar = 22, width = PANEL * 3 + gap * 2;
  const layers = [];
  for (const [i, p] of PANELS.entries()) {
    // A service that refuses a request answers a blank picture (England's does now
    // and then), and the tile service keeps it: a panel of one colour is asked
    // again at a slightly different size, which is another cache entry.
    let png;
    for (let attempt = 0; attempt < 3 && !png; attempt++) {
      const px = Math.round(metres / DRAW_M_PER_PX) + attempt * 2;
      const drawn = await sharp(await get(`${TILES}/bbox/${bboxOf(row, metres)}/${px}x${px}.png?terrainSource=${src}&${p.query}`)).resize(PANEL, PANEL).png().toBuffer();
      const { channels } = await sharp(drawn).extract({ left: 0, top: 0, width: PANEL, height: PANEL - 30 }).stats();
      if (Math.max(...channels.slice(0, 3).map((c) => c.stdev)) >= 8) png = drawn;
      else await new Promise((ok) => setTimeout(ok, 5000));
    }
    if (!png) throw new Error(`blank panel: ${p.label}`);
    const left = i * (PANEL + gap);
    layers.push({ input: png, left, top: bar });
    const text = i === 0 ? `${p.label} · ${metres} m across` : p.label;
    layers.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${PANEL}" height="${bar}"><rect width="100%" height="100%" fill="#111"/><text x="6" y="15" font-family="Arial, sans-serif" font-size="12" fill="#fff">${esc(text)}</text></svg>`), left, top: 0 });
  }
  await sharp({ create: { width, height: PANEL + bar, channels: 3, background: '#111' } }).composite(layers).webp({ quality: 74 }).toFile(file);
  return fs.statSync(file).size;
}

const text = /^https?:/.test(CSV) ? await (await fetch(CSV)).text() : fs.readFileSync(CSV, 'utf8');
const source = parseCsv(text);
const readings = JSON.parse(fs.readFileSync(path.join(here, 'chthonos-readings.json'), 'utf8'));
const previous = (KEEP || ONLY) && fs.existsSync(OUT) ? new Map(JSON.parse(fs.readFileSync(OUT, 'utf8')).rows.map((r) => [r.id, r])) : new Map();
fs.mkdirSync(PICS, { recursive: true });

const rows = [];
for (const r of source) {
  const row = {
    id: r.candidate_id,
    tier: r.tier.startsWith('TIER_1') ? 1 : 2,
    country: r.country.replace('United Kingdom (Wales)', 'Wales').replace('Scotland (UK)', 'Scotland').replace('United Kingdom', 'England'),
    region: r.region.replace(/\s+—\s+/g, ' - '),
    what: KINDS[r.morphology] ?? r.morphology,
    size: [round(num(r.diameter_or_length_m)), round(num(r.width_m))].filter((v) => v != null),
    relief: round(num(r.relief_amplitude_cm)),
    data: DATA[r.theater] ?? r.theater,
    lat: Number(r.lat),
    lng: Number(r.lon),
    p: Math.round(Number(r.posterior_prob) * 100) / 100,
  };
  const file = path.join(PICS, `${row.id}.webp`);
  const kept = previous.get(row.id);
  if (kept && !ONLY?.includes(row.id) && (!kept.pic || fs.existsSync(file))) {
    const { verdict, line, ...rest } = kept;
    rows.push({ ...rest, ...row, ...(readings[row.id] ?? {}) });
    continue;
  }

  const box = Math.min(500, Math.max(250, Math.round((Math.max(...row.size, 20) * 5) / 10) * 10));
  const tried = [];
  // Sources by the share of the box they fill, a full one first.
  const filled = [];
  for (const c of candidates({ ...row, country: r.country })) {
    try {
      const valid = await validShare(c.id, row, box, 240);
      tried.push(`${c.id} ${valid.toFixed(2)}`);
      if (valid >= MIN_VALID) filled.push({ ...c, valid });
    } catch (e) { tried.push(`${c.id} failed: ${String(e.message).slice(0, 60)}`); }
  }
  filled.sort((a, b) => (b.valid >= FULL) - (a.valid >= FULL) || b.valid - a.valid);
  for (const c of filled) {
    const valid = c.valid;
    try {
      const bytes = await picture(c.id, row, box, file);
      Object.assign(row, { src: c.id, srcName: c.name, valid: Math.round(valid * 100) / 100, box, pic: true });
      console.log(row.id, c.id, `valid ${valid.toFixed(2)}`, `${Math.round(bytes / 1024)} KB`, `(${tried.join('; ')})`);
      break;
    } catch (e) { tried.push(`${c.id} picture failed: ${String(e.message).slice(0, 60)}`); }
  }
  if (!row.src) { if (tried.length) console.log(row.id, 'no fine terrain:', tried.join('; ')); if (fs.existsSync(file)) fs.rmSync(file); }
  rows.push({ ...row, ...(readings[row.id] ?? {}) });
}

const lidar = rows.filter((r) => r.src);
const out = {
  source: 'https://github.com/mjsechrest2/chthonos-archaeological-forensics/blob/main/docs/data/chthonos_ironclad_catalog.csv',
  read: new Date().toISOString().slice(0, 10),
  counts: { rows: rows.length, fineTerrain: lidar.length, pictures: rows.filter((r) => r.pic).length, judged: rows.filter((r) => r.verdict && r.verdict !== 'not-judged').length },
  rows,
};
fs.writeFileSync(OUT, `${JSON.stringify(out, null, 1)}\n`);
console.log(out.counts);
