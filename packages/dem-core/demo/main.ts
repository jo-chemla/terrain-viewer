import { demSource, slope, skyViewFactor, localReliefModel, type DemGrid } from "@iconem/dem-core"

const N = 512
const dem = demSource({ tiles: "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp", encoding: "terrarium", tileSize: N, maxzoom: 12 })
const PLACE = { lng: 6.865, lat: 45.833 } // Mont Blanc

function tileAt(z: number) {
  const world = 2 ** z, sin = Math.sin((PLACE.lat * Math.PI) / 180)
  return { x: Math.floor(((PLACE.lng + 180) / 360) * world), y: Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * world) }
}

/** A square of numbers as greys between two ends. */
function draw(title: string, values: ArrayLike<number>, size: number, min: number, max: number, unit: string) {
  const figure = document.createElement("figure")
  const canvas = document.createElement("canvas")
  canvas.width = canvas.height = size
  const image = new ImageData(size, size)
  for (let i = 0; i < size * size; i++) {
    const g = Math.max(0, Math.min(255, Math.round(((values[i] - min) / (max - min)) * 255)))
    image.data.set([g, g, g, 255], i * 4)
  }
  canvas.getContext("2d")!.putImageData(image, 0, 0)
  const caption = document.createElement("figcaption")
  caption.textContent = `${title}: black ${min} ${unit}, white ${max} ${unit}`
  figure.append(canvas, caption)
  document.getElementById("figures")!.append(figure)
}

async function run() {
  const z = Number((document.getElementById("zoom") as HTMLSelectElement).value)
  const radius = Number((document.getElementById("radius") as HTMLSelectElement).value)
  const status = document.getElementById("status")!
  document.getElementById("figures")!.replaceChildren()
  status.textContent = "reading…"
  const { x, y } = tileAt(z)

  // The tile with `radius` pixels of its neighbours on every side: the
  // kernels below then have real ground beyond the tile's edge.
  const started = performance.now()
  const padded = await dem.padded(z, x, y, { halo: radius })
  const read = performance.now() - started
  const grid: DemGrid = { data: padded.data, width: padded.stride, height: padded.stride, pixelSizeM: padded.pixelSizeM, valid: padded.valid }

  const t0 = performance.now()
  const results = {
    slope: slope(grid),
    svf: skyViewFactor(grid, { radius }),
    lrm: localReliefModel(grid, { radius: 16 }),
  }
  const computed = performance.now() - t0

  // Back to the tile alone: the border was only there to be read.
  const crop = (values: Float32Array) => {
    const out = new Float32Array(N * N)
    for (let r = 0; r < N; r++) out.set(values.subarray((r + radius) * padded.stride + radius, (r + radius) * padded.stride + radius + N), r * N)
    return out
  }
  const heights = crop(padded.data)
  let low = Infinity, high = -Infinity
  for (const h of heights) { if (h < low) low = h; if (h > high) high = h }
  draw("Elevation", heights, N, Math.floor(low), Math.ceil(high), "m")
  draw("Slope", crop(results.slope), N, 0, 60, "°")
  draw("Sky-view factor", crop(results.svf), N, 0.6, 1, "")
  draw("Local relief model", crop(results.lrm), N, -40, 40, "m")
  status.textContent = `tile ${z}/${x}/${y}, pixels of ${padded.pixelSizeM.toFixed(1)} m; read in ${read.toFixed(0)} ms, three kernels in ${computed.toFixed(0)} ms`
  Object.assign(window, { __demo: { dem, padded, results, tile: { z, x, y } } })
}

document.getElementById("zoom")!.addEventListener("change", run)
document.getElementById("radius")!.addEventListener("change", run)
run().catch((error) => { document.getElementById("status")!.textContent = String(error) })
