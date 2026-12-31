// A GLB turned about its vertical axis. The landmarks library places a model at a point and has no
// heading: a catalog whose models are not already turned to the north (EveryLandmark's "unplaced
// studies") is turned here, in the file's own bytes, before the library reads it.
//
// The model is in metres, +X east, +Y up, +Z south. A heading is in degrees clockwise from north,
// seen from above: what the model has toward -Z ends up toward the compass bearing `heading`.
// Only what such a file holds is handled: 32-bit float POSITION and NORMAL, nodes without a
// transform. Anything else throws, and the model is not drawn rather than drawn askew.
//
//   node scripts/test-lib.mjs lib/glb-turn.test.ts

const GLB_MAGIC = 0x46546c67, JSON_CHUNK = 0x4e4f534a, BIN_CHUNK = 0x004e4942
const FLOAT = 5126

/** A point of the model (x east, z south) once turned to `heading`. */
export function turnedXZ(x: number, z: number, heading: number): [number, number] {
  const a = (heading * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a)
  return [x * c - z * s, x * s + z * c]
}

interface Accessor { bufferView?: number; byteOffset?: number; componentType: number; count: number; type: string; min?: number[]; max?: number[]; sparse?: unknown }
interface Gltf {
  accessors?: Accessor[]
  bufferViews?: { buffer: number; byteOffset?: number; byteStride?: number }[]
  meshes?: { primitives: { attributes: Record<string, number> }[] }[]
  nodes?: { matrix?: unknown; rotation?: unknown; translation?: unknown; scale?: unknown }[]
}

/** The GLB turned to `heading`, as a new buffer. Zero gives the same bytes back. */
export function turnGlb(glb: ArrayBuffer, heading: number): ArrayBuffer {
  if (!(((heading % 360) + 360) % 360)) return glb
  const view = new DataView(glb)
  if (view.byteLength < 28 || view.getUint32(0, true) !== GLB_MAGIC || view.getUint32(16, true) !== JSON_CHUNK) throw new Error("turnGlb: not a GLB")
  const jsonLength = view.getUint32(12, true)
  const gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, jsonLength))) as Gltf
  const binAt = 20 + jsonLength
  if (binAt + 8 > view.byteLength || view.getUint32(binAt + 4, true) !== BIN_CHUNK) throw new Error("turnGlb: no binary chunk")
  if ((gltf.nodes ?? []).some((n) => n.matrix || n.rotation || n.translation || n.scale)) throw new Error("turnGlb: a node with a transform")

  // Each accessor once: two primitives may share one.
  const positions = new Set<number>(), normals = new Set<number>()
  for (const mesh of gltf.meshes ?? []) for (const p of mesh.primitives) {
    if (p.attributes.POSITION !== undefined) positions.add(p.attributes.POSITION)
    if (p.attributes.NORMAL !== undefined) normals.add(p.attributes.NORMAL)
  }
  const bin = new Uint8Array(glb.slice(binAt + 8, binAt + 8 + view.getUint32(binAt, true)))
  const data = new DataView(bin.buffer)
  for (const index of new Set([...positions, ...normals])) {
    const a = gltf.accessors?.[index], bv = a?.bufferView === undefined ? undefined : gltf.bufferViews?.[a.bufferView]
    if (!a || !bv || bv.buffer !== 0 || a.sparse || a.componentType !== FLOAT || a.type !== "VEC3") throw new Error("turnGlb: an accessor that is not plain 32-bit floats")
    const at = (bv.byteOffset ?? 0) + (a.byteOffset ?? 0), stride = bv.byteStride || 12
    let [x0, z0, x1, z1] = [Infinity, Infinity, -Infinity, -Infinity]
    for (let i = 0; i < a.count; i++) {
      const o = at + i * stride
      const [x, z] = turnedXZ(data.getFloat32(o, true), data.getFloat32(o + 8, true), heading)
      data.setFloat32(o, x, true)
      data.setFloat32(o + 8, z, true)
      // The limits as the file holds them: single precision, read back.
      const fx = data.getFloat32(o, true), fz = data.getFloat32(o + 8, true)
      x0 = Math.min(x0, fx); x1 = Math.max(x1, fx); z0 = Math.min(z0, fz); z1 = Math.max(z1, fz)
    }
    if (positions.has(index) && a.min && a.max && a.count) { a.min = [x0, a.min[1], z0]; a.max = [x1, a.max[1], z1] }
  }

  // The JSON again (the limits changed), padded with spaces to four bytes as the format asks.
  const text = new TextEncoder().encode(JSON.stringify(gltf))
  const padded = Math.ceil(text.length / 4) * 4
  const out = new Uint8Array(12 + 8 + padded + 8 + bin.length)
  const head = new DataView(out.buffer)
  head.setUint32(0, GLB_MAGIC, true); head.setUint32(4, 2, true); head.setUint32(8, out.length, true)
  head.setUint32(12, padded, true); head.setUint32(16, JSON_CHUNK, true)
  out.fill(0x20, 20, 20 + padded)
  out.set(text, 20)
  head.setUint32(20 + padded, bin.length, true); head.setUint32(24 + padded, BIN_CHUNK, true)
  out.set(bin, 28 + padded)
  return out.buffer
}
