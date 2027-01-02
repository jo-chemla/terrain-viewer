/// <reference lib="webworker" />
// The worker of the shadow removal and of the sharpening: it runs the jobs of
// lib/deshadow-jobs.ts off the page, so panning stays smooth while tiles are
// made.
import { runDeshadowJob, type DeshadowJob } from "./deshadow-jobs"

export type { DeshadowTileJob, DeshadowStatsJob, DeshadowLightJob, DeshadowEstimateJob, DeshadowJob, SunMeasure, DeshadowEstimateResult, DeshadowReply } from "./deshadow-jobs"

const scope = self as unknown as DedicatedWorkerGlobalScope
const running = new Map<number, AbortController>()

scope.onmessage = (e: MessageEvent<DeshadowJob>) => {
  const job = e.data
  if (job.kind === "abort") { running.get(job.id)?.abort(); return }
  const controller = new AbortController()
  running.set(job.id, controller)
  void runDeshadowJob(job, controller.signal).then(({ reply, transfer }) => scope.postMessage(reply, transfer)).finally(() => running.delete(job.id))
}
