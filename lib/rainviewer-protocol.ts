// Registers `rainviewer://` (lib/rainviewer.ts) with MapLibre and the app's
// protocol registry. Imported for its side effect by MapSources.tsx: no
// request is made until a tile of the scheme is asked for.
import { registerProtocol } from "./protocol-registry"
import { RAINVIEWER_SCHEME, createFrameSource, fetchRainviewerTile } from "./rainviewer"

const latest = createFrameSource()

registerProtocol(RAINVIEWER_SCHEME, async (params, controller) => ({
  data: await fetchRainviewerTile(params.url, latest, undefined, controller.signal),
}))
