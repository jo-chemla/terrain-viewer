// Stands in for maplibre-gl in the Node bundles (build.mjs): the protocol
// code registers handlers with it, which Node has no use for.
export const addProtocol = () => { }
export const removeProtocol = () => { }
// The classes maplibre-xy's Underzoom checks for when it is built
// (lib/underzoom.ts makes one when its module loads, and the layer paints
// the service bundles reach that module). Nothing here uses them: without
// them every render answered 500 "Invalid maplibregl object" (2026-12-20).
export class Point { }
export class LngLat { }
export class MercatorCoordinate { }
export default { addProtocol, removeProtocol, Point, LngLat, MercatorCoordinate }
