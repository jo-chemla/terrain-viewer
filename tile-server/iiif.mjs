// Georeferenced IIIF maps (Allmaps) for the imagery retiler (raster.mjs):
// a Georeference Annotation (https://iiif.io/api/extension/georef/), its
// IIIF image warped into Web Mercator tiles in Node, as Allmaps' own tile
// server does.
//
//   annotation  an Annotation (one map) or an AnnotationPage (several, drawn
//               in order, later ones on top): its control points
//               (resourceCoords -> lng, lat), its transformation (polynomial
//               order 1 to 3, thin plate spline, projective, Helmert,
//               straight) and its mask (the SvgSelector's polygon, resource
//               pixels): what lies outside the mask is transparent
//   image       the IIIF Image API service the annotation targets (1, 2 or
//               3), read by its tiles (info.json `tiles`, the scale factor
//               that fits) or, without tiles, by one region request
//
// The fit is @allmaps/transform's GeneralGcpTransformer (bundled from the
// app, generated/app-render.mjs), from resource pixels to Web Mercator
// metres, as Allmaps fits it (differentHandedness: image rows go down). A
// tile asks the backward transformation where each of its pixels comes from
// (raster.mjs retileRgba, a 17 x 17 grid interpolated in between): the
// reader's own "CRS" is the image, x right and y up (the row negated), so
// the retiler's bounding boxes keep north up.
//
// The address is the annotation's (annotations.allmaps.org/maps/<id>,
// /images/<id>, /manifests/<id>, or any server's), or an Allmaps Viewer link
// (viewer.allmaps.org/?url=<annotation>).

const R = 6378137
const toMerc = (lng, lat) => [(R * lng * Math.PI) / 180, R * Math.log(Math.tan(Math.PI / 4 + (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 360))]
const status = (code, message) => Object.assign(new Error(message), { status: code })

/** The annotation's address from what was given: an Allmaps Viewer or
 *  Editor link gives its `url` parameter. */
export function annotationUrlOf(u) {
  const s = String(u ?? "").replace(/^(iiif|allmaps):\/\//i, "")
  try {
    const p = new URL(s)
    if (/(^|\.)allmaps\.org$/i.test(p.hostname) && !/^annotations\./i.test(p.hostname) && p.searchParams.get("url")) return p.searchParams.get("url")
  } catch { /* not a URL: given as is */ }
  return s
}

/** The transformation type of @allmaps/transform for an annotation's. */
function transformationType(t) {
  const type = t?.type ?? "polynomial"
  if (type === "polynomial") {
    const order = Number(t?.options?.order ?? 1)
    return order >= 3 ? "polynomial3" : order === 2 ? "polynomial2" : "polynomial"
  }
  if (["thinPlateSpline", "projective", "helmert", "straight"].includes(type)) return type
  return "polynomial"
}

/** The polygon of an SvgSelector (resource pixels), or null. */
function maskOf(selector, width, height) {
  const v = selector?.value ?? ""
  const pts = /points\s*=\s*"([^"]*)"/i.exec(v)?.[1]
  if (!pts) return width && height ? [[0, 0], [width, 0], [width, height], [0, height]] : null
  const nums = pts.trim().split(/[\s,]+/).map(Number)
  const ring = []
  for (let i = 0; i + 1 < nums.length; i += 2) if (Number.isFinite(nums[i]) && Number.isFinite(nums[i + 1])) ring.push([nums[i], nums[i + 1]])
  return ring.length >= 3 ? ring : null
}

/** The maps of an annotation document: [{ imageId, imageType, width,
 *  height, gcps, type, mask }]. */
export function mapsOf(doc) {
  const items = doc?.type === "AnnotationPage" ? doc.items ?? [] : [doc]
  const out = []
  for (const a of items) {
    const target = a?.target ?? {}
    const src = typeof target.source === "string" ? { id: target.source } : target.source ?? {}
    const imageId = String(src.id ?? src["@id"] ?? "").replace(/\/info\.json$/, "")
    if (!imageId) continue
    const gcps = []
    for (const f of a.body?.features ?? []) {
      const rc = f.properties?.resourceCoords ?? f.properties?.pixelCoords
      const c = f.geometry?.coordinates
      if (Array.isArray(rc) && Array.isArray(c) && [rc[0], rc[1], c[0], c[1]].every(Number.isFinite)) gcps.push({ source: [rc[0], rc[1]], destination: toMerc(c[0], c[1]) })
    }
    if (gcps.length < 2) continue
    out.push({
      imageId, imageType: src.type ?? src["@type"] ?? "", width: Number(src.width) || 0, height: Number(src.height) || 0,
      gcps, type: transformationType(a.body?.transformation), mask: maskOf(target.selector, Number(src.width), Number(src.height)),
    })
  }
  return out
}

/** The fewest control points each transformation needs. */
const MIN_GCPS = { straight: 2, helmert: 2, polynomial: 3, polynomial2: 6, polynomial3: 10, projective: 4, thinPlateSpline: 3 }

/** Clears the pixels of `out` (w x h, covering resource pixels
 *  [x0, y0, x1, y1), rows down) outside the ring, one scanline at a time. */
function applyMask(out, w, h, [x0, y0, x1, y1], ring) {
  const kx = (x1 - x0) / w, ky = (y1 - y0) / h
  const xs = []
  for (let j = 0; j < h; j++) {
    const y = y0 + (j + 0.5) * ky
    xs.length = 0
    for (let i = 0, k = ring.length - 1; i < ring.length; k = i++) {
      const [xa, ya] = ring[i], [xb, yb] = ring[k]
      if (ya > y !== yb > y) xs.push(((xb - xa) * (y - ya)) / (yb - ya) + xa)
    }
    xs.sort((a, b) => a - b)
    let n = 0
    for (let i = 0; i < w; i++) {
      const x = x0 + (i + 0.5) * kx
      while (n < xs.length && xs[n] <= x) n++
      if (n % 2 === 0) out[(j * w + i) * 4 + 3] = 0
    }
  }
}

/** One map of an annotation as a reader of raster.mjs: `fwd` (Web Mercator
 *  -> the image, y up), `mercBounds` (where the masked image lands), and
 *  `read(bbox, w, h)` in image pixels. `h` are raster.mjs's helpers
 *  ({ app, getText, getBytes, decodeImage, resample }). */
async function mapReader(map, h) {
  const A = await h.app()
  if (map.gcps.length < (MIN_GCPS[map.type] ?? 3)) throw status(400, `the annotation has ${map.gcps.length} control points, too few for its ${map.type} transformation`)
  const tr = new A.GeneralGcpTransformer(map.gcps, map.type, { differentHandedness: true })
  // The image service.
  let info
  try { info = JSON.parse(await h.getText(`${map.imageId}/info.json`)) } catch (e) { throw status(502, `the IIIF image service could not be read: ${e.message}`) }
  const W = Number(info.width) || map.width, H = Number(info.height) || map.height
  if (!W || !H) throw status(502, "the IIIF image service gives no size")
  const ctx = [].concat(info["@context"] ?? []).join(" ")
  const v3 = /image\/3/.test(ctx) || /ImageService3/.test(map.imageType) || info.type === "ImageService3"
  const v1 = /image\/1/.test(ctx) || /ImageService1/.test(map.imageType)
  const t0 = (info.tiles ?? [])[0]
  const tw = t0?.width ?? 0, th = t0?.height ?? t0?.width ?? 0
  const factors = (t0?.scaleFactors ?? [1]).slice().sort((a, b) => a - b)
  const quality = v1 ? "native" : "default"
  const region = (x, y, w, hh, sw, sh) => `${map.imageId}/${x},${y},${w},${hh}/${v3 ? `${sw},${sh}` : `${sw},`}/0/${quality}.jpg`
  const mask = map.mask ?? [[0, 0], [W, 0], [W, H], [0, H]]
  // Where the masked image lands, in Web Mercator.
  let mx0 = Infinity, my0 = Infinity, mx1 = -Infinity, my1 = -Infinity
  for (let i = 0; i < mask.length; i++) {
    const [ax, ay] = mask[i], [bx, by] = mask[(i + 1) % mask.length]
    for (let k = 0; k < 8; k++) {
      const [x, y] = tr.transformForward([ax + ((bx - ax) * k) / 8, ay + ((by - ay) * k) / 8])
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue
      mx0 = Math.min(mx0, x); mx1 = Math.max(mx1, x); my0 = Math.min(my0, y); my1 = Math.max(my1, y)
    }
  }
  return {
    srs: "iiif", bounds: [0, -H, W, 0], mercBounds: [mx0, my0, mx1, my1],
    fwd: (x, y) => { const p = tr.transformBackward([x, y]); return [p[0], -p[1]] },
    async read([bx0, by0, bx1, by1], w, hh) {
      // Resource pixels, rows down.
      const x0 = bx0, x1 = bx1, y0 = -by1, y1 = -by0
      const cx0 = Math.max(0, Math.floor(x0)), cy0 = Math.max(0, Math.floor(y0)), cx1 = Math.min(W, Math.ceil(x1)), cy1 = Math.min(H, Math.ceil(y1))
      if (cx1 <= cx0 || cy1 <= cy0) return null
      const perOut = (x1 - x0) / w
      let out
      if (tw > 0) {
        // The coarsest scale factor still at least as fine as the output.
        let sf = factors[0]
        for (const f of factors) if (f <= perOut * 1.01) sf = f
        const span = tw * sf, spanY = th * sf
        const c0 = Math.floor(cx0 / span), c1 = Math.floor((cx1 - 1) / span), r0 = Math.floor(cy0 / spanY), r1 = Math.floor((cy1 - 1) / spanY)
        if ((c1 - c0 + 1) * (r1 - r0 + 1) > 64) return null
        const mw = Math.ceil(((c1 - c0 + 1) * span) / sf), mh = Math.ceil(((r1 - r0 + 1) * spanY) / sf)
        const mosaic = new Uint8ClampedArray(mw * mh * 4)
        let any = false
        const jobs = []
        for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
          const rx = c * span, ry = r * spanY, rw = Math.min(span, W - rx), rh = Math.min(spanY, H - ry)
          if (rw <= 0 || rh <= 0) continue
          const sw = Math.ceil(rw / sf), sh = Math.ceil(rh / sf)
          jobs.push(h.getBytes(region(rx, ry, rw, rh, sw, sh)).then(h.decodeImage).then((img) => {
            if (!img) return
            any = true
            const t = img.width === sw && img.height === sh ? img.data : h.resample(img.data, img.width, img.height, [0, 0, img.width, img.height], sw, sh)
            const ox = (c - c0) * tw, oy = (r - r0) * th
            for (let j = 0; j < sh && oy + j < mh; j++) mosaic.set(t.subarray(j * sw * 4, j * sw * 4 + Math.min(sw, mw - ox) * 4), ((oy + j) * mw + ox) * 4)
          }).catch(() => { }))
        }
        await Promise.all(jobs)
        if (!any) return null
        const ox = c0 * span, oy = r0 * spanY
        out = h.resample(mosaic, mw, mh, [(x0 - ox) / sf, (y0 - oy) / sf, (x1 - ox) / sf, (y1 - oy) / sf], w, hh)
      } else {
        // No tiles listed: the region at about the output's size.
        const sw = Math.max(1, Math.min(cx1 - cx0, Math.ceil(((cx1 - cx0) / (x1 - x0)) * w))), sh = Math.max(1, Math.ceil(((cy1 - cy0) * sw) / (cx1 - cx0)))
        const img = await h.decodeImage(await h.getBytes(region(cx0, cy0, cx1 - cx0, cy1 - cy0, sw, sh)))
        if (!img) return null
        const kx = img.width / (cx1 - cx0), ky = img.height / (cy1 - cy0)
        out = h.resample(img.data, img.width, img.height, [(x0 - cx0) * kx, (y0 - cy0) * ky, (x1 - cx0) * kx, (y1 - cy0) * ky], w, hh)
      }
      applyMask(out, w, hh, [x0, y0, x1, y1], mask)
      return out
    },
  }
}

/** The reader of an annotation: `{ parts: [map readers], mercBounds }`,
 *  drawn by raster.mjs one map over the other. */
export async function iiifReader(url, h) {
  const annotation = annotationUrlOf(url)
  let doc
  try { doc = JSON.parse(await h.getText(annotation)) } catch (e) { throw e.status ? e : status(502, `the Georeference Annotation could not be read: ${e.message}`) }
  const maps = mapsOf(doc)
  if (!maps.length) throw status(400, "not a Georeference Annotation (no map with control points)")
  const parts = (await Promise.allSettled(maps.map((m) => mapReader(m, h)))).filter((r) => r.status === "fulfilled").map((r) => r.value)
  if (!parts.length) {
    const first = (await Promise.allSettled([mapReader(maps[0], h)]))[0]
    throw first.reason ?? status(502, "no map of the annotation could be read")
  }
  const b = parts.map((p) => p.mercBounds)
  return { srs: "iiif", parts, mercBounds: [Math.min(...b.map((x) => x[0])), Math.min(...b.map((x) => x[1])), Math.max(...b.map((x) => x[2])), Math.max(...b.map((x) => x[3]))] }
}
