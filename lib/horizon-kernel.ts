// The per-pixel horizon-angle loop behind Sky View Factor and Openness: the
// code lives in packages/dem-core (src/kernels/horizon.ts); this module keeps
// the app's import path.
export { computeHorizonRows, computeHorizonValues, type HorizonAggregate, type HorizonFarRing, type HorizonKernelInput } from "@iconem/dem-core"
