// Hands control back to the browser's main-thread event loop (a macrotask, not
// just a microtask — a plain `await Promise.resolve()` wouldn't let a queued
// click/input event run first). addProtocol handlers execute on the main
// thread, not a worker, so a large enough halo (SVF/Openness's ray-marched
// search radius, an order of magnitude more per-pixel work than every other
// mode's fixed 3x3/5x5 window) can block the thread long enough that a
// checkbox click sits queued behind the whole tile's computation instead of
// registering immediately. Yielding every YIELD_EVERY_ROWS rows interleaves
// this work with the rest of the event loop without changing its total cost.
export const YIELD_EVERY_ROWS = 16
// Not setTimeout(0): browsers clamp nested timeouts to 4 ms, so a 512 px
// tile yielding every 16 rows waited 32 x 4 = about 130 ms doing nothing,
// on top of its compute (Blobness: 315 ms a tile, of which 160 ms of work,
// 2026-11-17). scheduler.yield() where it exists, else a MessageChannel
// task: both are real macrotasks (input and rendering still get their turn)
// with no minimum delay.
// The channel is opened at the first yield, and in Node its port holds the
// process open only while a yield is waiting (ref / unref, which a
// browser's port does not have): importing this module keeps nothing alive.
type YieldPort = MessagePort & { ref?: () => void; unref?: () => void }
let yieldChannel: { port1: YieldPort; port2: YieldPort } | null | undefined
const yieldResolvers: Array<() => void> = []
function openYieldChannel() {
  if (typeof MessageChannel === "undefined") return null
  const channel = new MessageChannel() as { port1: YieldPort; port2: YieldPort }
  channel.port1.onmessage = () => {
    yieldResolvers.shift()?.()
    if (!yieldResolvers.length) channel.port1.unref?.()
  }
  channel.port1.unref?.()
  return channel
}
export function yieldToMainThread(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler
  if (scheduler?.yield) return scheduler.yield()
  if (yieldChannel === undefined) yieldChannel = openYieldChannel()
  const channel = yieldChannel
  if (!channel) return new Promise((resolve) => setTimeout(resolve, 0))
  return new Promise((resolve) => { yieldResolvers.push(resolve); channel.port1.ref?.(); channel.port2.postMessage(0) })
}
