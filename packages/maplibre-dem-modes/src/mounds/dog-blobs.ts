// The scale-space Difference-of-Gaussians blob detector lives in
// @iconem/dem-core (src/mounds/dog-blobs.ts) since 2026-12-29, so that the
// core's worker pool can run it; this file keeps the package's names.
export {
  detectDogBlobs, dogHaloPx, dogLadder, sigmaForDiameter, dogGaussianBlur as gaussianBlur,
  MAX_SIGMA_PX, DOG_SCALE_STEP, type DogBlobOptions, type DogBlob,
} from "@iconem/dem-core"
