// The app link of one row of the CHTHONOS catalogue, shared by the build
// script (build-chthonos-catalog.mjs) and the page's table
// (src/components/chthonos-catalog.tsx).
//
// A row with fine lidar opens three linked views of that terrain, the same
// three as its picture: multidirectional hillshade with slope over it, local
// relief model, sky-view factor. A row with only a coarse world grid opens Esri's imagery,
// since nothing of a 30 m stone enclosure shows in a 15 to 30 m grid.

// Zoom at which `metres` of ground fill `px` screen pixels at this latitude
// (MapLibre's 512 px tiles).
const zoomFor = (lat, metres, px) => Math.round(Math.log2((78271.517 * Math.cos((lat * Math.PI) / 180) * px) / metres) * 10) / 10;

export const LRM = { radius: 16, min: -0.6, max: 0.6 };
export const SVF = { radius: 16, min: 70 };
export const SLOPE = { ramp: 'transparent-black', max: 30, opacity: 0.6 };

/** @param {{ id: string, lat: number, lng: number, src?: string | null, box?: number }} row */
export function chthonosHref(row) {
  const q = new URLSearchParams({ appMode: 'terrain', viewMode: '2d', lat: row.lat.toFixed(6), lng: row.lng.toFixed(6), pitch: '0', bearing: '0' });
  if (!row.src) {
    q.set('zoom', '17');
    q.set('showRasterBasemap', 'true');
    q.set('basemapSource', 'esri');
    q.set('showHillshade', 'false');
  } else {
    q.set('zoom', String(zoomFor(row.lat, row.box ?? 300, 430)));
    q.set('splitStyle', 'side-by-side');
    q.set('gridLayout', '3x1');
    for (const v of 'ABC') q.set(`terrainSource${v}`, row.src);
    q.set('vizSync', 'false');
    q.set('vizViews', 'showHillshade:A;showTerrainAnalysis:A;showSlope:A;showReliefVisualization:BC;showLrm:B;showSvf:C');
    q.set('showRasterBasemap', 'false');
    q.set('showHillshade', 'true');
    q.set('hillshadeMethod', 'aspect-multidir');
    q.set('showTerrainAnalysis', 'true');
    q.set('showSlope', 'true');
    q.set('slopeColorRamp', SLOPE.ramp);
    q.set('slopeMaxDegrees', String(SLOPE.max));
    q.set('slopeOpacity', String(SLOPE.opacity));
    q.set('showReliefVisualization', 'true');
    q.set('showLrm', 'true');
    q.set('lrmRadius', String(LRM.radius));
    q.set('lrmMin', String(LRM.min));
    q.set('lrmMax', String(LRM.max));
    q.set('showSvf', 'true');
    q.set('svfRadius', String(SVF.radius));
    q.set('svfMin', String(SVF.min));
  }
  q.set('place', row.id);
  return `/?${q}`;
}

export const CHTHONOS_REPO = 'https://github.com/mjsechrest2/chthonos-archaeological-forensics';
export const chthonosPlate = (id) => `${CHTHONOS_REPO}/blob/main/docs/plates/${id}.jpg`;
