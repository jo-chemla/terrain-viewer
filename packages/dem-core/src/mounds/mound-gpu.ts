// The two mound detectors with their heavy first step on a GPU path, the
// rest as on the CPU: what a worker of the pool runs when a mound tile asks
// for a path (worker.ts). The GPU does arithmetic only:
//  - difference of Gaussians: the ladder of blurs (../gpu/ladder.ts). The
//    differences of levels, the search for extrema over position and scale,
//    the parabolas and the edge test stay dogSetup's own code;
//  - local relief method: the first grid, the small smoothed ground minus the
//    large one (the "moundLrm" job of ../gpu/jobs.ts). The extrema, the merge
//    and the three vetoes stay computeMoundLrm's.
// A path that cannot run, or fails, hands the tile to the CPU kernel, here,
// in the same worker.
import { runGpuJob, runGpuLadder, ladderJob, moundLrmJob, type GpuPath } from "../gpu/index.ts"
import { dogGaussianBlur, dogSetup, type DogBlob } from "./dog-blobs.ts"
import { computeMoundLrm, type MoundLrmKernelInput } from "./mound-lrm.ts"
import type { MoundDogKernelInput } from "../run-kernel.ts"

export type MoundPath = GpuPath | "cpu"

/** detectDogBlobs with the blurs of `path`. */
export async function moundDogOn(path: GpuPath | "auto", input: MoundDogKernelInput): Promise<{ blobs: DogBlob[]; path: MoundPath }> {
  const setup = dogSetup(input.padded, input.stride, input.halo, input.n, input.groundResM, input.options, input.valid)
  if (!setup) return { blobs: [], path: "cpu" }
  const used = { path: "cpu" as MoundPath }
  const levels = await runGpuLadder(path, ladderJob(setup.base, setup.m, setup.m, setup.sigmas), used)
  if (levels) return { blobs: setup.search((j) => levels[j]), path: used.path }
  return { blobs: setup.search((j) => dogGaussianBlur(setup.base, setup.m, setup.m, setup.sigmas[j])), path: "cpu" }
}

/** computeMoundLrm with its first grid from `path`. */
export async function moundLrmOn(path: GpuPath | "auto", input: MoundLrmKernelInput): Promise<{ values: Float64Array; path: MoundPath }> {
  const used = { path: "cpu" as MoundPath }
  const grid = await runGpuJob(path, moundLrmJob(input), used)
  return { values: computeMoundLrm(input, grid), path: grid ? used.path : "cpu" }
}
