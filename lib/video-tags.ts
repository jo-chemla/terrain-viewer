// Writes where a recorded video comes from into its container: title,
// description, the link that reopens the view (comment), the data credits
// and licences (copyright), the software (encoder). No frame is touched: the
// encoded samples are copied into a new file of the same container.
//
// A pass after the recording, not mediabunny's tags set before it: the
// header is written with the first frames, when the sources a later frame
// shows (another date, another layer) are not known yet, and the
// MediaRecorder fallback has no tags at all.
import { BlobSource, BufferTarget, Conversion, Input, MP4, Mp4OutputFormat, Output, WEBM, WebMOutputFormat, type MetadataTags } from "mediabunny"
import type { FileOrigin } from "./export-origin"

const tagsOf = (origin: FileOrigin, title: string, webm: boolean): MetadataTags => ({
  title,
  comment: origin.url,
  // "desc" and "cprt" are the MP4 atoms players and ffprobe read; mediabunny's own
  // `description` goes to "©des", which they do not.
  raw: webm
    ? { DESCRIPTION: origin.description, COPYRIGHT: origin.copyright, ENCODER: origin.software }
    : { desc: origin.description, cprt: origin.copyright, "©too": origin.software },
})

/** The same video with its origin in the container's tags. Throws when the
 *  file is not an MP4 or a WebM mediabunny reads. */
export async function tagVideo(blob: Blob, origin: FileOrigin, title = "Terrain Viewer animation"): Promise<Blob> {
  const input = new Input({ source: new BlobSource(blob), formats: [MP4, WEBM] })
  try {
    const webm = (await input.getFormat()) === WEBM
    const target = new BufferTarget()
    const output = new Output({ format: webm ? new WebMOutputFormat() : new Mp4OutputFormat({ fastStart: "fragmented" }), target })
    const conversion = await Conversion.init({ input, output, tags: tagsOf(origin, title, webm), showWarnings: false })
    if (!conversion.isValid) throw new Error("the recorded video cannot be copied")
    await conversion.execute()
    return new Blob([target.buffer!], { type: blob.type || (webm ? "video/webm" : "video/mp4") })
  } finally {
    input.dispose()
  }
}
