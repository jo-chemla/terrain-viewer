// What counts as "no data" in an elevation raster, whatever convention its
// server chose: a value that is not a number, a sentinel of huge magnitude
// (±3.4e38, GDAL's float extremes), and, when the caller says so, anything
// at or below a floor (−9999 and what a server's resampling smears between
// it and the ground).

/** Magnitude beyond which a sample is a sentinel rather than terrain,
 *  whatever its sign: far above anything a real source holds, below the
 *  Float32 and Float64 extremes GDAL writes as no-data. */
export const SENTINEL_MAGNITUDE = 1e30

/** A sample that is not real terrain: not a number, or an out-of-range sentinel. */
export function isSentinel(v: number): boolean {
  return !isFinite(v) || Math.abs(v) >= SENTINEL_MAGNITUDE
}

export interface NodataConfig {
  /** At or below this (metres) counts as a hole. */
  nodataFloor?: number
  /** Metres a hole is replaced with. */
  nodataFill?: number
}

/** The pair, each implying the other when given alone ("anything under −20
 *  becomes −20"). Null when neither is set: the data is then left untouched. */
export function resolveNodata({ nodataFloor, nodataFill }: NodataConfig): { floor: number; fill: number } | null {
  const floor = nodataFloor ?? nodataFill
  const fill = nodataFill ?? nodataFloor
  if (floor === undefined || fill === undefined || !isFinite(floor) || !isFinite(fill)) return null
  return { floor, fill }
}
