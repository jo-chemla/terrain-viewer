---
name: opentopography-vrt-slow-credit-stated
description: OpenTopography's global VRTs (COP30 above all) are slow, not broken - HTTP/1.1 host, ~0.9 MB blocks; the map credit of a source is stated from its record before the source mounts
type: project
---

**OpenTopography global VRTs are slow, not broken (measured 2026-11-29, Chrome, France).** CORS, Range and the URLs are fine (`opentopography.s3.sdsc.edu`, MinIO, origin echoed, preflight allows Range). COP30 (`custom-global-cop30`): the 11.7 MB index takes ~6.3 s, parse ~1.2 s, so the source mounts ~8 s after load; a cold z10 view over Mont Blanc then needs ~300 range requests and finishes at ~41 s. Why: the host speaks HTTP/1.1 only (Chrome: six connections per host, ~0.6 s per request), and the COP30 COGs are deflated with no predictor, so each 512x512 Float32 block is ~0.9 MB at every overview level (geotiff does pick the right overview). ESA's own COGs (`copernicus-dem-30m.s3.amazonaws.com`) answer the preflight with 403 (no CORS), so they cannot replace the mirror in the browser. A headless agent-browser shows a white map: test headed, with `?lat=&lng=&zoom=` (not a `#map=` hash).

**The map credit is stated from the record.** `setStatedCredit(map, "terrain", credit)` (components/MapControls/AttributionControlCollapsed.tsx) puts a source's credit on the attribution line while its `<Source>` is not mounted (VRT waiting for its index, COG for its header, a file that never opens); TerrainSources withdraws it once mounted, and the vendor's identical string takes over. `sourceCredit` (lib/source-credit.ts) appends the DOI as a doi.org link, falling back to the Library entry's DOI for a stored snapshot without one; the "every field" dialog does the same through `withLibraryCitation` (source-cite.tsx).

**Why:** the user saw GLO-30 "never" arrive and its DOI arrive late on the attribution button.
**How to apply:** don't chase CORS for an OpenTopography source that is merely slow; check `nextHopProtocol`/request queueing first. A new source slot that can mount late should state its credit the same way.
