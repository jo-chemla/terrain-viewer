#!/usr/bin/env node
// Six-panel pictures of an earthwork for the gallery pages: the aerial photo,
// then five views of the fine terrain in the app's modes, the same panels as
// the app link printed with each (earthworkHref).
//
//   cd tile-server && pnpm install && PORT=3400 pnpm start     # in another shell
//   node docs/scripts/build-earthwork-panels.mjs --tiles http://localhost:3400 [--only slug,slug] [--links]
//
// Places are in earthwork-places.json: { slug, dir, name, lat, lng, metres,
// src, lrm? }. `dir` is the folder under docs/public/screenshots (on the
// docs-media release: `pnpm docs:media` first, `pnpm docs:media:push` after).
// One request at a time: the national services return holes when several run
// together. Panels are drawn at a fixed ground scale and reduced afterwards,
// because the local relief model's radius is in pixels of the request.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const sharp = createRequire(path.join(root, 'tile-server/package.json'))('sharp');

const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf(`--${name}`); return i < 0 ? undefined : args[i + 1]; };
const TILES = arg('tiles') ?? 'http://localhost:3400';
const ONLY = arg('only')?.split(',');
const PANEL = 520;
const places = JSON.parse(fs.readFileSync(path.join(here, 'earthwork-places.json'), 'utf8'));

const zoomFor = (lat, metres, px) => Math.round(Math.log2((78271.517 * Math.cos((lat * Math.PI) / 180) * px) / metres) * 100) / 100;
const lrmOf = (p) => p.lrm ?? 0.75;

/** The app link of a place: six linked views, the panels of its picture. */
export function earthworkHref(p) {
  const q = new URLSearchParams({ appMode: 'terrain', viewMode: '2d', zoom: String(zoomFor(p.lat, p.metres, 430)), lat: String(p.lat), lng: String(p.lng), pitch: '0', bearing: '0', splitStyle: 'side-by-side', gridLayout: '3x2' });
  for (const v of 'ABCDEF') q.set(`terrainSource${v}`, p.src);
  q.set('vizSync', 'false');
  q.set('vizViews', 'showRasterBasemap:A;showHillshade:B;showTerrainAnalysis:C;showSlope:C;showReliefVisualization:DEF;showLrm:D;showSvf:E;showOpenness:F');
  for (const [k, v] of Object.entries({ showRasterBasemap: 'true', basemapSourceA: 'esri', showHillshade: 'true', hillshadeMethod: 'aspect-multidir', showTerrainAnalysis: 'true', showSlope: 'true', slopeMaxDegrees: '30', showReliefVisualization: 'true', showLrm: 'true', lrmRadius: '8', lrmMin: String(-lrmOf(p)), lrmMax: String(lrmOf(p)), showSvf: 'true', svfRadius: '16', showOpenness: 'true', opennessRadius: '16', place: p.name })) q.set(k, v);
  return `/?${q}`;
}

function box(p) {
  const dy = p.metres / 2 / 111320, dx = p.metres / 2 / (111320 * Math.cos((p.lat * Math.PI) / 180));
  return [p.lng - dx, p.lat - dy, p.lng + dx, p.lat + dy];
}
async function get(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(300_000) });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return Buffer.from(await r.arrayBuffer());
}
const merc = ([w, s, e, n]) => {
  const x = (lon) => (lon * 20037508.342789244) / 180;
  const y = (lat) => (Math.log(Math.tan(((90 + lat) * Math.PI) / 360)) * 20037508.342789244) / Math.PI;
  return [x(w), y(s), x(e), y(n)].join(',');
};
const panels = (p) => [
  { label: `Aerial photo (Esri World Imagery) · ${p.metres} m across`, photo: true },
  { label: 'Hillshade from several directions', query: 'modes=hillshade&hillshadeMethod=aspect-multidir' },
  { label: 'Slope, 0 to 30°', query: 'modes=slope&slopeMaxDegrees=30' },
  { label: `Local relief model, ±${lrmOf(p)} m`, query: `modes=lrm&lrmRadius=8&lrmMin=${-lrmOf(p)}&lrmMax=${lrmOf(p)}` },
  { label: 'Sky-view factor', query: 'modes=svf&svfRadius=16' },
  { label: 'Openness, positive', query: 'modes=openness&opennessRadius=16' },
];
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

async function picture(p) {
  const gap = 4, bar = 26, b = box(p);
  // 0.4 m a pixel up to 600 m across, coarser beyond (the service caps a side).
  const px = Math.min(2000, Math.round(p.metres / (p.mPerPx ?? 0.4)));
  const layers = [];
  for (const [i, panel] of panels(p).entries()) {
    let png;
    if (panel.photo) {
      png = await get(`https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?bbox=${merc(b)}&bboxSR=3857&imageSR=3857&size=1040,1040&format=jpg&f=image`);
    } else {
      for (let attempt = 0; attempt < 3 && !png; attempt++) {
        const drawn = await get(`${TILES}/bbox/${b.map((v) => v.toFixed(6)).join(',')}/${px + attempt * 2}x${px + attempt * 2}.png?terrainSource=${p.src}&${panel.query}`);
        const { channels } = await sharp(drawn).stats();
        if (Math.max(...channels.slice(0, 3).map((c) => c.stdev)) >= 3) png = drawn;
        else await new Promise((ok) => setTimeout(ok, 4000));
      }
      if (!png) throw new Error(`blank panel: ${panel.label}`);
    }
    const left = (i % 3) * (PANEL + gap), top = Math.floor(i / 3) * (PANEL + bar + gap);
    layers.push({ input: await sharp(png).resize(PANEL, PANEL).flatten({ background: '#fff' }).png().toBuffer(), left, top: top + bar });
    layers.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${PANEL}" height="${bar}"><rect width="100%" height="100%" fill="#111"/><text x="8" y="18" font-family="Arial, sans-serif" font-size="14" fill="#fff">${esc(panel.label)}</text></svg>`), left, top });
    console.error(`  ${p.slug}: ${panel.label}`);
  }
  const file = path.join(root, 'docs/public/screenshots', p.dir, `${p.slug}.webp`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await sharp({ create: { width: PANEL * 3 + gap * 2, height: (PANEL + bar) * 2 + gap, channels: 3, background: '#111' } }).composite(layers).webp({ quality: 78 }).toFile(file);
  console.error(`${p.slug}: ${Math.round(fs.statSync(file).size / 1024)} KB`);
}

if (args.includes('--links')) {
  for (const p of places) console.log(`${p.slug}\n${earthworkHref(p)}\n`);
} else if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1].endsWith('build-earthwork-panels.mjs')) {
  for (const p of places) if (!ONLY || ONLY.includes(p.slug)) await picture(p);
}
