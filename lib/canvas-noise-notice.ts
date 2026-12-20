// The warning for a browser that randomises what a page reads from a canvas
// and has no VideoFrame either (Firefox with resistFingerprinting, LibreWolf,
// Tor Browser): every mode computed in the page would be noise. See
// packages/dem-core/src/bitmap-pixels.ts for what was measured.
import { pushToast } from "@/components/ui/toast"
import { setNoisyCanvasListener } from "./bitmap-pixels"

setNoisyCanvasListener(() => pushToast({
  key: "canvas-noise", tone: "alert", duration: 60000,
  title: "This browser scrambles the terrain's numbers",
  body: "Its fingerprinting protection randomises the pixels a page reads back, so slope, sky view and the other computed modes will look like noise. In Firefox or LibreWolf, click the picture icon in the address bar and allow canvas data for this site, then reload.",
}))
