// Vite resolves this to a hashed asset URL and emits the file; the wasm is not
// inlined in the lerc package, and its own default loader looks for it next to
// the script, which is wrong for any bundled build. Importing the URL is free -
// it compiles to a string constant, and the 117 kB wasm is only fetched when
// the first lerc:// tile is asked (the decoder too: @iconem/maplibre-dem-formats/lerc
// loads both on demand).
import lercWasmUrl from "lerc/lerc-wasm.wasm?url"
import { fetchLercTile } from "@iconem/maplibre-dem-formats/lerc"
import { terrariumPixelsHolesAtZero } from "@iconem/maplibre-dem-formats"
import { toTileImage, type TileImage } from "./tile-image"

/**
 * `lerc://` - ArcGIS **tiled elevation services**, which serve LERC-compressed
 * float rasters rather than any RGB packing. The motivating source is Esri's
 * World Elevation 3D (`elevation3d.arcgis.com/.../Terrain3D/ImageServer`), a
 * global best-available blend that is keyless and CORS-open on this endpoint.
 *
 * LERC (Limited Error Raster Compression) is Esri's open raster codec: a real
 * float grid plus a validity mask, compressed to a stated maximum per-pixel
 * error - 0.1 m for Terrain3D. Decoding it gives metres directly, so this is
 * the same shape as float32dem://: decode floats, re-encode as Terrarium, hand
 * maplibre an ordinary raster-dem tile.
 *
 * URL: lerc://<host+path, no scheme>, with the tile placeholders left in the
 * template for maplibre to substitute. ArcGIS orders them **z/y/x**, which
 * needs no special handling here - maplibre substitutes each placeholder where
 * it finds it, so a template ending `/tile/{z}/{y}/{x}` simply works.
 *
 * NOTE on the ImageServer's other endpoints: `exportImage` on the same service
 * only ever answers anonymously from a coarse overview (`WorldDTM_OV256` -
 * about 2.5 km/px, which renders an alpine valley as a smooth ramp), and
 * passing an explicit fine `pixelSize` does not change that. The `/tile`
 * pyramid below is the one that serves real resolution without a token.
 */
// The decoding (the mask, the 257 px tiles cut to 256) is the package's; this
// file keeps the address format and the wasm's address in this build.

export async function lercProtocol(
  params: { url: string },
  abortController: AbortController,
): Promise<{ data: TileImage }> {
  const url = `https://${params.url.replace(/^lerc:\/\//, "")}`
  const raster = await fetchLercTile(url, { wasmUrl: lercWasmUrl, signal: abortController.signal })
  // A hole is written as 0 m with alpha 254 - maplibre ignores alpha and
  // sees flat ground, while this app's own decoders read the cell as
  // invalid. A transparent pixel would premultiply to the Terrain-RGB
  // floor instead. See /dev/demdiff-protocol for the convention.
  return { data: await toTileImage(terrariumPixelsHolesAtZero(raster), raster.width, raster.height) }
}
