// Where a bare H.264 stream comes from, written in the stream: the last
// resort of the video export has no container, so no tags (lib/video-tags.ts).
// The format has its own place for free text: an SEI unit "user data
// unregistered" (H.264 annex D, payload type 5), 16 bytes naming the kind of
// text, then the text. x264 writes its settings the same way. Decoders skip
// it; ffprobe, MediaInfo and `strings` show it.
//   node scripts/test-lib.mjs lib/h264-sei.test.ts
import type { FileOrigin } from "./export-origin"

/** Names this payload as ours: the ASCII of "terrain-viewer/1". */
const UUID = new TextEncoder().encode("terrain-viewer/1")

export const isRawH264 = (blob: Blob) => blob.type === "video/h264"

/** Type 6 NAL unit, start code included, holding `text`. */
export function seiUserData(text: string): Uint8Array {
  const body = new TextEncoder().encode(text)
  const size = UUID.length + body.length
  const rbsp: number[] = [5]
  let rest = size
  for (; rest >= 255; rest -= 255) rbsp.push(255)
  rbsp.push(rest, ...UUID, ...body, 0x80)
  // Two zero bytes then 0 to 3 would read as a start code: a 3 goes between.
  const out: number[] = [0, 0, 0, 1, 6]
  let zeros = 0
  for (const b of rbsp) {
    if (zeros >= 2 && b <= 3) { out.push(3); zeros = 0 }
    out.push(b)
    zeros = b === 0 ? zeros + 1 : 0
  }
  return Uint8Array.from(out)
}

/** Where the SEI unit goes: after an access unit delimiter when the stream
 *  opens with one (it must stay first), else at the start. */
function insertAt(head: Uint8Array): number {
  const at = head[0] === 0 && head[1] === 0 && head[2] === 1 ? 3 : head[0] === 0 && head[1] === 0 && head[2] === 0 && head[3] === 1 ? 4 : -1
  if (at < 0) throw new Error("not an H.264 stream with start codes")
  if ((head[at] & 31) !== 9) return 0
  for (let i = at + 1; i + 2 < head.length; i++) if (head[i] === 0 && head[i + 1] === 0 && (head[i + 2] === 1 || (head[i + 2] === 0 && head[i + 3] === 1))) return i
  return 0
}

export async function tagRawH264(blob: Blob, origin: FileOrigin, title = "Terrain Viewer animation"): Promise<Blob> {
  const head = new Uint8Array(await blob.slice(0, 64).arrayBuffer())
  const at = insertAt(head)
  const text = [`title: ${title}`, `description: ${origin.description}`, `comment: ${origin.url}`, `copyright: ${origin.copyright}`, `encoder: ${origin.software}`].join("\n")
  return new Blob([blob.slice(0, at), seiUserData(text) as Uint8Array<ArrayBuffer>, blob.slice(at)], { type: blob.type })
}
