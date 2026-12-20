// The one shape every kernel takes when it is called without tiles: a raw
// elevation buffer, row by row from the north-west, and the ground size of a
// pixel. No MapLibre, no fetch: a GeoTIFF read with geotiff.js, a Node
// script or a test calls these directly.

export interface DemGrid {
  /** Heights in metres, `width * height`, row by row from the north-west. */
  data: Float32Array
  width: number
  height: number
  /** Ground size of one pixel, in metres (on Web Mercator tiles: the size at
   *  the tile's latitude, `tileGroundResolutionM`). */
  pixelSizeM: number
  /** 1 where the height is real, 0 on a hole. Absent: every pixel is real. */
  valid?: Uint8Array
}

/** What a kernel says about itself, whatever its options. */
export interface KernelInfo<O> {
  /** Pixels read beyond the pixel computed: the border a tile needs from its
   *  neighbours, and the width of the band that is not exact on a lone buffer. */
  halo(options?: O): number
  /** Unit of the values returned. */
  unit: string
  /** A range that suits a colour ramp on ordinary terrain. */
  range: readonly [number, number]
}

/** A kernel: a grid and options in, one value per pixel out, in `unit`. */
export type Kernel<O> = ((grid: DemGrid, options?: O) => Float32Array) & KernelInfo<O>

export function defineKernel<O>(run: (grid: DemGrid, options?: O) => Float32Array, info: KernelInfo<O>): Kernel<O> {
  return Object.assign(run, info)
}

export interface PaddedGrid {
  /** `(width + 2 halo) * (height + 2 halo)` heights. */
  padded: Float32Array
  /** Width of a padded row. */
  stride: number
  /** Number of padded rows. */
  rows: number
}

/** The buffer with a border of `halo` pixels that repeat its edge: what a
 *  tile gets from its neighbours, a lone buffer has to make up. */
export function padGrid(grid: DemGrid, halo: number): PaddedGrid {
  const { data, width, height } = grid
  const stride = width + 2 * halo, rows = height + 2 * halo
  const padded = new Float32Array(stride * rows)
  for (let pr = 0; pr < rows; pr++) {
    const r = Math.min(height - 1, Math.max(0, pr - halo)) * width
    const base = pr * stride
    padded.fill(data[r], base, base + halo)
    padded.set(data.subarray(r, r + width), base + halo)
    padded.fill(data[r + width - 1], base + halo + width, base + stride)
  }
  return { padded, stride, rows }
}

/** 1 where a kernel of this halo read only real pixels of the buffer: at
 *  least `halo` pixels from its edge, and from any hole of `valid`. The
 *  values elsewhere were computed on a repeated edge or across a hole. */
export function exactMask(grid: DemGrid, halo: number): Uint8Array {
  const { width, height, valid } = grid
  const mask = new Uint8Array(width * height)
  const tmp = new Uint8Array(width * height)
  // Rows, then columns: a pixel keeps its 1 when the whole run of 2 halo + 1
  // around it is inside the buffer and real (a running count of real pixels).
  for (let r = 0; r < height; r++) {
    let run = 0
    for (let c = 0; c < width; c++) {
      run = !valid || valid[r * width + c] ? run + 1 : 0
      const centre = c - halo
      if (centre >= halo && run >= 2 * halo + 1) tmp[r * width + centre] = 1
    }
  }
  for (let c = 0; c < width; c++) {
    let run = 0
    for (let r = 0; r < height; r++) {
      run = tmp[r * width + c] ? run + 1 : 0
      const centre = r - halo
      if (centre >= halo && run >= 2 * halo + 1) mask[centre * width + c] = 1
    }
  }
  return mask
}

export interface CoarseLevel extends PaddedGrid {
  /** Fine pixels per coarse pixel, a side. */
  scale: number
}

/** The buffer averaged down by 2^levels (a coarse pixel is the mean of the
 *  fine pixels it covers, as an ancestor tile of a pyramid), with a border of
 *  one coarse pixel that repeats its edge. What the local relief model and
 *  local dominance read for their wide radius. */
export function coarseLevel(grid: DemGrid, levels: number): CoarseLevel {
  const { data, width, height } = grid
  const scale = 1 << levels
  const cw = Math.ceil(width / scale), ch = Math.ceil(height / scale)
  const coarse = new Float32Array(cw * ch)
  for (let j = 0; j < ch; j++) {
    for (let i = 0; i < cw; i++) {
      let sum = 0, count = 0
      for (let r = j * scale, r1 = Math.min(height, r + scale); r < r1; r++) {
        for (let c = i * scale, c1 = Math.min(width, c + scale); c < c1; c++) { sum += data[r * width + c]; count++ }
      }
      coarse[j * cw + i] = sum / count
    }
  }
  return { ...padGrid({ data: coarse, width: cw, height: ch, pixelSizeM: grid.pixelSizeM * scale }, 1), scale }
}
