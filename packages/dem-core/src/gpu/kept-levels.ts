// The coarse levels of a job, kept on the GPU between tiles. The tiles under
// one ancestor are all given the same grids (the core keeps them, see
// AncestorGridCache in ../dem-core.ts), and a kept grid carries a number
// (../kept-grids.ts): a job whose levels are all kept grids finds here the
// texture (WebGL 2) or the buffer (WebGPU) another tile has already sent,
// instead of sending 1 MB a level again.
//
// One entry is the levels of a job, in order: the layers of one texture.
// Each path has its own list, bounded in bytes, least recently used out
// first, the texture or buffer deleted as it leaves. Nothing here holds a
// grid: when the core drops one, its number is never asked again and the
// entry leaves in its turn.
import { keptGridId } from "../kept-grids.ts"
import type { GpuJob } from "./jobs.ts"

let maxBytes = 32 * 1024 * 1024

/** Jobs whose levels were already on the GPU, and jobs that sent them. */
export const levelStats = { kept: 0, sent: 0 }

/** Bytes of levels a GPU path keeps at most (each path its own; default
 *  32 MB). 0 keeps none: every job sends its levels, as before 2026-12-26. */
export function setGpuLevelCacheBytes(bytes: number): void { maxBytes = Math.max(0, bytes) }
export function gpuLevelCacheBytes(): number { return maxBytes }

export function levelBytes(job: GpuJob): number {
  return Math.max(1, job.levels.length) * job.levelW * job.levelH * 4
}

/** What names the levels of a job; null when one of them is not a kept grid
 *  (its contents may change), when there is none, or when they would not fit. */
export function levelsKey(job: GpuJob): string | null {
  if (!job.levels.length || levelBytes(job) > maxBytes) return null
  let key = `${job.levelW}x${job.levelH}`
  for (const level of job.levels) {
    const id = keptGridId(level)
    if (id === undefined || level.length !== job.levelW * job.levelH) return null
    key += `,${id}`
  }
  return key
}

/** The kept levels of one path: `free` deletes a texture or a buffer. */
export class KeptLevels<T> {
  private entries = new Map<string, { resource: T; bytes: number }>()
  bytes = 0
  private free: (resource: T) => void
  constructor(free: (resource: T) => void) { this.free = free }

  get size(): number { return this.entries.size }

  get(key: string): T | undefined {
    const entry = this.entries.get(key)
    if (!entry) return undefined
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry.resource
  }

  /** Keeps `resource`, and frees the oldest ones above the bound (never this one). */
  add(key: string, resource: T, bytes: number): void {
    this.entries.set(key, { resource, bytes })
    this.bytes += bytes
    this.trim(key)
  }

  /** Down to the bound (it may have been lowered since). */
  trim(except?: string): void {
    for (const [key, entry] of this.entries) {
      if (this.bytes <= maxBytes) break
      if (key === except) continue
      this.entries.delete(key)
      this.bytes -= entry.bytes
      this.free(entry.resource)
    }
  }

  /** Drops one entry and frees it (levels a device refused). */
  delete(key: string): void {
    const entry = this.entries.get(key)
    if (!entry) return
    this.entries.delete(key)
    this.bytes -= entry.bytes
    this.free(entry.resource)
  }

  /** Forgets everything; `free` false when the context that held them is gone. */
  clear(free: boolean): void {
    if (free) for (const entry of this.entries.values()) this.free(entry.resource)
    this.entries.clear()
    this.bytes = 0
  }
}
