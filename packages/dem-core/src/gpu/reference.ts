// The shaders' arithmetic as a plain function: the same job, the same
// samples in the same order, every operation rounded to 32 bits as a GPU
// does. It runs in Node, where no GPU does: the test compares it with the
// CPU kernels, which says how far 32-bit arithmetic and the shaders' own
// arctangent can be from them. The shaders themselves (./glsl.ts, ./wgsl.ts)
// are this function written twice more, and are compared with the CPU
// kernels in a browser.
import { P, WINDOW_TENSOR, type GpuJob } from "./jobs.ts"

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

const PI = f(Math.PI), HALF_PI = f(Math.PI / 2), TWO_OVER_PI = f(2 / Math.PI)

/** The angle of (x, y), from atanf of a ratio at most 1: no overflow, and
 *  exactly 0, a quarter or half a turn on the axes. */
function atan2f(y: number, x: number): number {
  const ax = Math.abs(x), ay = Math.abs(y)
  const hi = Math.max(ax, ay)
  if (hi === 0) return 0
  let a = atanf(f(Math.min(ax, ay) / hi))
  if (ay > ax) a = f(HALF_PI - a)
  if (x < 0) a = f(PI - a)
  return y < 0 ? -a : a
}

/** Blobness, the eigenvalue ratio or the orientation of a structure tensor. */
function tensorValue(m: number, xx: number, yy: number, xy: number): number {
  const trace = f(xx + yy)
  if (trace < 1e-9) return 0
  if (m === WINDOW_TENSOR) return f(f(f(f(xx * yy) - f(xy * xy)) / trace) * 1.5625)
  const dif = f(xx - yy)
  if (m === WINDOW_TENSOR + 1) {
    const disc = f(Math.sqrt(f(f(dif * dif) + f(4 * f(xy * xy)))))
    const lmax = f(f(trace + disc) * 0.5), lmin = f(f(trace - disc) * 0.5)
    return lmax > 1e-12 ? f(f(lmin / lmax) * 100) : 0
  }
  const compass = f(180 - f(f(0.5 * atan2f(f(2 * xy), dif)) * RAD_TO_DEG))
  return compass >= 180 ? f(compass - 180) : compass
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
  } else if (job.kind === "moundLrm") {
    for (let row = 0; row < n; row++) {
      const sy = levelCoord(P.LEVEL, 2, row - 1), ly = levelCoord(P.LEVEL + 4, 2, row - 1)
      for (let col = 0; col < n; col++) {
        const sx = levelCoord(P.LEVEL, 1, col - 1), lx = levelCoord(P.LEVEL + 4, 1, col - 1)
        const c = levels[0][clamp(Math.floor(sy), maxY) * levelW + clamp(Math.floor(sx), maxX)]
        out[row * n + col] = f(bilinearDiff(0, sx, 0, 0, sy, 0, 0, c) - bilinearDiff(1, lx, 0, 0, ly, 0, 0, c))
      }
    }
  } else if (job.kind === "window") {
    // One pixel and its neighbours, every height as its difference with the
    // centre pixel (see WINDOW in ./glsl.ts, the same lines).
    const halo = p[P.HALO], m = p[P.MEASURE], inv = p[P.INV_RES], inv2 = f(inv * inv)
    const e = new Float32Array(25)
    const sq = (x: number) => f(x * x)
    for (let row = 0; row < n; row++) {
      for (let col = 0; col < n; col++) {
        const base = (row + halo) * gridW + col + halo
        const c = grid[base]
        let v = 0
        if (m >= WINDOW_TENSOR) {
          for (let j = 0; j < 25; j++) e[j] = grid[base + (Math.floor(j / 5) - 2) * gridW + (j % 5) - 2] - c
          let xx = 0, yy = 0, xy = 0
          for (let dr = 0; dr < 3; dr++) {
            for (let dc = 0; dc < 3; dc++) {
              const o = dr * 5 + dc
              const gx = f(f(f(f(e[o] - e[o + 2]) + f(2 * f(e[o + 5] - e[o + 7]))) + f(e[o + 10] - e[o + 12])) * inv)
              const gy = f(f(f(f(e[o + 10] - e[o]) + f(2 * f(e[o + 11] - e[o + 1]))) + f(e[o + 12] - e[o + 2])) * inv)
              xx = f(xx + f(gx * gx)); yy = f(yy + f(gy * gy)); xy = f(xy + f(gx * gy))
            }
          }
          v = tensorValue(m, f(xx / 9), f(yy / 9), f(xy / 9))
        } else {
          const d0 = f(grid[base - gridW - 1] - c), d1 = f(grid[base - gridW] - c), d2 = f(grid[base - gridW + 1] - c)
          const d3 = f(grid[base - 1] - c), d5 = f(grid[base + 1] - c)
          const d6 = f(grid[base + gridW - 1] - c), d7 = f(grid[base + gridW] - c), d8 = f(grid[base + gridW + 1] - c)
          if (m <= 1) {
            const gx = f(f(f(f(d0 - d2) + f(2 * f(d3 - d5))) + f(d6 - d8)) * inv)
            const gy = f(f(f(f(d6 - d0) + f(2 * f(d7 - d1))) + f(d8 - d2)) * inv)
            if (m === 0) v = f(atanf(f(f(Math.sqrt(f(sq(gx) + sq(gy)))) * 0.125)) * RAD_TO_DEG)
            else { v = f(atan2f(gx, gy) * RAD_TO_DEG); if (v < 0) v = f(v + 360) }
          } else if (m === 2) {
            v = f(0 - f(f(f(f(f(f(f(f(d0 + d1) + d2) + d3) + d5) + d6) + d7) + d8) * 0.125))
          } else if (m === 3) {
            v = f(Math.sqrt(f(f(f(f(f(f(f(sq(d0) + sq(d1)) + sq(d2)) + sq(d3)) + sq(d5)) + sq(d6)) + sq(d7)) + sq(d8))))
          } else if (m === 4) {
            v = f(Math.max(d0, d1, d2, d3, d5, d6, d7, d8, 0) - Math.min(d0, d1, d2, d3, d5, d6, d7, d8, 0))
          } else if (m === 5) {
            v = f(f(f(f(f(f(d1 + d3) + d5) + d7) * inv) * inv) * 100)
          } else if (m === 10) {
            const tr = f(f(d5 + d3) + f(d7 + d1)), df = f(f(d5 + d3) - f(d7 + d1)), s = f(f(f(d2 - d0) + f(d6 - d8)) * 0.25)
            v = f(0 - f(TWO_OVER_PI * atan2f(tr, f(Math.sqrt(f(sq(df) + f(4 * sq(s))))))))
          } else {
            const pp = f(f(f(d5 - d3) * inv) * 0.5), q = f(f(f(d7 - d1) * inv) * 0.5)
            const r = f(f(d5 + d3) * inv2), t = f(f(d7 + d1) * inv2), s = f(f(f(f(d2 - d0) + f(d6 - d8)) * inv2) * 0.25)
            const g = f(sq(pp) + sq(q))
            if (m === 6) {
              if (g >= 1e-12) v = f(f(100 * f(f(f(f(r * pp) * pp) + f(f(f(2 * s) * pp) * q)) + f(f(t * q) * q))) / f(f(g * f(1 + g)) * f(Math.sqrt(f(1 + g)))))
            } else if (m === 7) {
              if (g >= 1e-12) v = f(f(100 * f(f(f(f(r * q) * q) - f(f(f(2 * s) * pp) * q)) + f(f(t * pp) * pp))) / f(g * f(Math.sqrt(g))))
            } else if (m === 8) {
              v = f(f(f(r * t) - sq(s)) * 10000)
            } else {
              v = f(50 * f(Math.sqrt(f(f(sq(f(r + t)) + sq(f(r - t))) + f(4 * sq(s))))))
            }
          }
        }
        out[row * n + col] = v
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
