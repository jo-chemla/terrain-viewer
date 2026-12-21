// The shaders' arithmetic as a plain function: the same job, the same
// samples in the same order, every operation rounded to 32 bits as a GPU
// does. It runs in Node, where no GPU does: the test compares it with the
// CPU kernels, which says how far 32-bit arithmetic and the shaders' own
// arctangent can be from them. The shaders themselves (./glsl.ts, ./wgsl.ts)
// are this function written twice more, and are compared with the CPU
// kernels in a browser.
import { P, type GpuJob } from "./jobs.ts"

const f = Math.fround
const RAD_TO_DEG = f(180 / Math.PI)

/** The shaders' arctangent (Cephes `atanf`): two range reductions and a
 *  polynomial, within about 2e-7 radians of the true value. Written out so
 *  that every GPU gives the same angle; a driver's own atan may be coarser. */
export function atanf(x: number): number {
  let a = Math.abs(x), y = 0
  if (a > 2.414213562373095) { y = f(Math.PI / 2); a = f(-1 / a) }
  else if (a > 0.4142135623730950) { y = f(Math.PI / 4); a = f(f(a - 1) / f(a + 1)) }
  const z = f(a * a)
  let p = f(f(f(0.0805374449538) * z) - f(0.138776856032))
  p = f(f(p * z) + f(0.199777106478))
  p = f(f(p * z) - f(0.333329491539))
  p = f(f(f(p * z) * a) + a)
  const r = f(y + p)
  return x < 0 ? -r : r
}

/** Runs a job: n × n values. */
export function runReference(job: GpuJob): Float32Array {
  const { params: p, grid, aux, levels, n } = job
  const gridW = p[P.GRID_W], auxW = p[P.AUX_W], levelW = p[P.LEVEL_W], levelH = p[P.LEVEL_H]
  const out = new Float32Array(n * n)
  const maxX = levelW - 1, maxY = levelH - 1
  const clamp = (v: number, hi: number) => (v < 0 ? 0 : v > hi ? hi : v)

  /** The bilinear blend of (level - c) around a position of the level: a
   *  base coordinate (levelCoord, exact: halves of a power of two) plus an
   *  offset given as its whole part and its fraction, per axis. The cell and
   *  the weights come from the fractions alone, and the four differences are
   *  exact on Terrarium heights: the blend loses no bits to the size of the
   *  level nor to the height of the ground. */
  function bilinearDiff(layer: number, bx: number, oxi: number, oxf: number, by: number, oyi: number, oyf: number, c: number): number {
    const L = levels[layer]
    const bxi = Math.floor(bx), byi = Math.floor(by)
    const sx = f(f(bx - bxi) + oxf), sy = f(f(by - byi) + oyf)
    const cx = Math.floor(sx), cy = Math.floor(sy)
    const fx0 = bxi + oxi + cx, fy0 = byi + oyi + cy
    const fx = f(sx - cx), fy = f(sy - cy)
    const x0 = clamp(fx0, maxX), x1 = clamp(fx0 + 1, maxX)
    const y0 = clamp(fy0, maxY) * levelW, y1 = clamp(fy0 + 1, maxY) * levelW
    const ux = f(1 - fx), uy = f(1 - fy)
    const a = f(f(f(L[y0 + x0] - c) * ux) * uy)
    const b = f(f(f(L[y0 + x1] - c) * fx) * uy)
    const d = f(f(f(L[y1 + x0] - c) * ux) * fy)
    const e = f(f(f(L[y1 + x1] - c) * fx) * fy)
    return f(f(f(a + b) + d) + e)
  }
  /** Pixel i of the tile in a level's padded pixels: (offset + i + 0.5) /
   *  scale - 0.5, plus 1 for the level's border. */
  const levelCoord = (base: number, offset: number, i: number) =>
    f(f(f(f(p[base + offset] + i) + 0.5) / p[base]) + 0.5)

  if (job.kind === "horizon") {
    const halo = p[P.HALO], D = p[P.DIRS], svf = p[P.SVF] > 0.5, sign = p[P.SIGN], rings = p[P.LEVELS]
    for (let row = 0; row < n; row++) {
      for (let col = 0; col < n; col++) {
        const base = (row + halo) * gridW + col + halo
        const c = grid[base]
        let sum = 0
        for (let d = 0; d < D; d++) {
          let best = -3e38
          const count = p[P.COUNTS + d]
          for (let j = 0; j < count; j++) {
            const q = (d * auxW + j) * 4
            const t = f(f(grid[base + aux[q + 1] * gridW + aux[q]] - c) * aux[q + 2])
            if (t > best) best = t
          }
          let t = best < -1e38 ? 0 : best
          for (let r = 0; r < rings; r++) {
            const lb = P.LEVEL + 4 * r
            const ax = levelCoord(lb, 1, col), ay = levelCoord(lb, 2, row)
            let md = -3e38
            for (let s = 0; s < 3; s++) {
              const q = ((D + d) * auxW + s) * 4
              const v = f(bilinearDiff(r, ax, aux[q], aux[q + 1], ay, aux[q + 2], aux[q + 3], c) * sign)
              if (v > md) md = v
            }
            const tr = f(md / p[lb + 3])
            if (tr > t) t = tr
          }
          if (svf) { if (t > 0) sum = f(sum + f(t / f(Math.sqrt(f(1 + f(t * t)))))) }
          else sum = f(sum + atanf(t))
        }
        out[row * n + col] = svf ? f(f(1 - f(sum / D)) * 100) : f(-f(sum / D) * RAD_TO_DEG)
      }
    }
  } else if (job.kind === "localDominance") {
    const D = p[P.DIRS], count = p[P.LEVELS]
    for (let row = 0; row < n; row++) {
      for (let col = 0; col < n; col++) {
        const c = grid[row * gridW + col]
        let sum = 0
        for (let li = 0; li < count; li++) {
          const lb = P.LEVEL + 4 * li
          const pcx = levelCoord(lb, 1, col), pcy = levelCoord(lb, 2, row)
          for (let d = 0; d < D; d++) {
            const diff = bilinearDiff(li, pcx, aux[d * 4], aux[d * 4 + 1], pcy, aux[d * 4 + 2], aux[d * 4 + 3], c)
            // The observer stands 1.6 m above the pixel.
            sum = f(sum + atanf(f(f(f(1.6) - diff) * p[lb + 3])))
          }
        }
        out[row * n + col] = f(f(sum / (count * D)) * RAD_TO_DEG)
      }
    }
  } else if (job.kind === "localRelief") {
    for (let row = 0; row < n; row++) {
      const gy = levelCoord(P.LEVEL, 2, row)
      for (let col = 0; col < n; col++) {
        const gx = levelCoord(P.LEVEL, 1, col)
        out[row * n + col] = -bilinearDiff(0, gx, 0, 0, gy, 0, 0, grid[row * gridW + col])
      }
    }
  } else {
    const halo = p[P.HALO], rowMajor = p[P.ROW_MAJOR] > 0.5, sa = p[P.MAJOR_SIGN], b = p[P.MINOR_STEP]
    const drop = p[P.DROP], J = p[P.STEPS], top = p[P.TOP], last = gridW - 1
    for (let row = 0; row < n; row++) {
      for (let col = 0; col < n; col++) {
        const h = grid[(row + halo) * gridW + col + halo]
        const major = halo + (rowMajor ? row : col), minor = halo + (rowMajor ? col : row)
        let shadow = 0
        for (let k = 1; k <= J; k++) {
          const line = f(h + f(k * drop))
          if (line >= top) break
          const s = f(minor + f(b * k))
          const s0 = Math.floor(s), w = f(s - s0)
          const m0 = clamp(s0, last), m1 = clamp(s0 + 1, last)
          const mj = major + sa * k
          const h0 = rowMajor ? grid[mj * gridW + m0] : grid[m0 * gridW + mj]
          const h1 = rowMajor ? grid[mj * gridW + m1] : grid[m1 * gridW + mj]
          if (f(h0 + f(f(h1 - h0) * w)) > line) { shadow = 1; break }
        }
        out[row * n + col] = shadow
      }
    }
  }
  return out
}
