// Pure TypeScript binary glTF 2.0 (.glb) parser for Engine optical_scene.glb 3D solid meshes.
// Decodes node hierarchies (glTF XYZW quaternions, translation, scale, or 4x4 column-major matrix),
// OpenSci extras (element_id, label, optical_role, part_class, geometry_status), PBR materials,
// and triangle POSITION / NORMAL / indices buffers into world-space mm solid meshes.

export interface GlbSolidMeshItem {
  id: string
  nodeIndex: number
  elementId: string
  label: string
  opticalRole: string
  partClass: string
  geometryKind: string
  geometryStatus: string
  rgba: [number, number, number, number]
  translucent: boolean
  positions: Float32Array
  normals: Float32Array
  indices: Uint32Array
  triangleCount: number
  vertexCount: number
  centroidMm: [number, number, number]
  boundsMinMm: [number, number, number]
  boundsMaxMm: [number, number, number]
}

export interface ParsedGlbSolidScene {
  byteLength: number
  generator: string
  meshes: GlbSolidMeshItem[]
  totalVertices: number
  totalTriangles: number
  boundsMinMm: [number, number, number]
  boundsMaxMm: [number, number, number]
  centerMm: [number, number, number]
  radiusMm: number
}

const GLB_MAGIC = 0x46546c67 // 'glTF'
const CHUNK_JSON = 0x4e4f534a // 'JSON'
const CHUNK_BIN = 0x004e4942 // 'BIN\0'

const TYPE_COUNTS: Record<string, number> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT4: 16,
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64')
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
  }
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

type Mat4 = Float64Array // 16 elements, column-major

function identityMat4(): Mat4 {
  const m = new Float64Array(16)
  m[0] = 1; m[5] = 1; m[10] = 1; m[15] = 1
  return m
}

function multiplyMat4(a: Mat4, b: Mat4): Mat4 {
  const out = new Float64Array(16)
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4]!, b1 = b[col * 4 + 1]!, b2 = b[col * 4 + 2]!, b3 = b[col * 4 + 3]!
    out[col * 4] = a[0]! * b0 + a[4]! * b1 + a[8]! * b2 + a[12]! * b3
    out[col * 4 + 1] = a[1]! * b0 + a[5]! * b1 + a[9]! * b2 + a[13]! * b3
    out[col * 4 + 2] = a[2]! * b0 + a[6]! * b1 + a[10]! * b2 + a[14]! * b3
    out[col * 4 + 3] = a[3]! * b0 + a[7]! * b1 + a[11]! * b2 + a[15]! * b3
  }
  return out
}

function nodeLocalMat4(node: Record<string, any>): Mat4 {
  if (Array.isArray(node.matrix) && node.matrix.length === 16 && node.matrix.every(Number.isFinite)) {
    const m = new Float64Array(16)
    for (let i = 0; i < 16; i++) m[i] = Number(node.matrix[i])
    return m
  }
  const t = Array.isArray(node.translation) && node.translation.length === 3 ? node.translation.map(Number) : [0, 0, 0]
  // glTF 2.0 node.rotation is [x, y, z, w] (XYZW order!)
  const r = Array.isArray(node.rotation) && node.rotation.length === 4 ? node.rotation.map(Number) : [0, 0, 0, 1]
  const s = Array.isArray(node.scale) && node.scale.length === 3 ? node.scale.map(Number) : [1, 1, 1]
  const [qx, qy, qz, qw] = r
  const [sx, sy, sz] = s
  const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz
  const xx = qx * x2, xy = qx * y2, xz = qx * z2
  const yy = qy * y2, yz = qy * z2, zz = qz * z2
  const wx = qw * x2, wy = qw * y2, wz = qw * z2

  const m = new Float64Array(16)
  m[0] = (1 - (yy + zz)) * sx
  m[1] = (xy + wz) * sx
  m[2] = (xz - wy) * sx
  m[3] = 0
  m[4] = (xy - wz) * sy
  m[5] = (1 - (xx + zz)) * sy
  m[6] = (yz + wx) * sy
  m[7] = 0
  m[8] = (xz + wy) * sz
  m[9] = (yz - wx) * sz
  m[10] = (1 - (xx + yy)) * sz
  m[11] = 0
  m[12] = t[0]!
  m[13] = t[1]!
  m[14] = t[2]!
  m[15] = 1
  return m
}

function normalMatrix3(m: Mat4): Float64Array {
  const a00 = m[0]!, a01 = m[4]!, a02 = m[8]!
  const a10 = m[1]!, a11 = m[5]!, a12 = m[9]!
  const a20 = m[2]!, a21 = m[6]!, a22 = m[10]!
  const b01 = a22 * a11 - a12 * a21
  const b11 = -a22 * a10 + a12 * a20
  const b21 = a21 * a10 - a11 * a20
  const det = a00 * b01 + a01 * b11 + a02 * b21
  const out = new Float64Array(9)
  if (Math.abs(det) < 1e-15) {
    out[0] = 1; out[4] = 1; out[8] = 1
    return out
  }
  const invDet = 1 / det
  // Inverse-transpose = cofactor(A) / det(A), stored column-major 3x3:
  // out[col * 3 + row] = C_{row, col} / det
  out[0] = b01 * invDet
  out[1] = (-a22 * a01 + a02 * a21) * invDet
  out[2] = (a12 * a01 - a02 * a11) * invDet
  out[3] = b11 * invDet
  out[4] = (a22 * a00 - a02 * a20) * invDet
  out[5] = (-a12 * a00 + a02 * a10) * invDet
  out[6] = b21 * invDet
  out[7] = (-a21 * a00 + a01 * a20) * invDet
  out[8] = (a11 * a00 - a01 * a10) * invDet
  return out
}

function readAccessorFloats(gltf: any, bin: DataView, accessorIdx: number): { values: Float32Array; count: number; numComponents: number } {
  const acc = gltf.accessors?.[accessorIdx]
  if (!acc || typeof acc.bufferView !== 'number') throw new Error(`Missing glTF accessor ${accessorIdx}.`)
  const bv = gltf.bufferViews?.[acc.bufferView]
  if (!bv) throw new Error(`Missing glTF bufferView ${acc.bufferView}.`)
  const numComponents = TYPE_COUNTS[String(acc.type)] ?? 0
  if (!numComponents) throw new Error(`Unsupported glTF accessor type ${String(acc.type)}.`)
  const count = Number(acc.count ?? 0)
  if (!Number.isInteger(count) || count < 0 || count > 500_000) throw new Error('glTF accessor count out of bounds.')
  if (acc.componentType !== 5126) throw new Error(`Expected FLOAT (5126) accessor, got ${String(acc.componentType)}.`)
  const baseOffset = Number(bv.byteOffset ?? 0) + Number(acc.byteOffset ?? 0)
  const stride = Number(bv.byteStride ?? numComponents * 4)
  const out = new Float32Array(count * numComponents)
  for (let i = 0; i < count; i++) {
    const rowOff = baseOffset + i * stride
    if (rowOff + numComponents * 4 > bin.byteLength) throw new Error('glTF FLOAT accessor exceeds BIN chunk.')
    for (let c = 0; c < numComponents; c++) {
      out[i * numComponents + c] = bin.getFloat32(rowOff + c * 4, true)
    }
  }
  return { values: out, count, numComponents }
}

function readAccessorIndices(gltf: any, bin: DataView, accessorIdx: number, vertexCount: number): Uint32Array {
  const acc = gltf.accessors?.[accessorIdx]
  if (!acc || typeof acc.bufferView !== 'number') throw new Error(`Missing glTF index accessor ${accessorIdx}.`)
  const bv = gltf.bufferViews?.[acc.bufferView]
  if (!bv) throw new Error(`Missing glTF index bufferView ${acc.bufferView}.`)
  const count = Number(acc.count ?? 0)
  if (!Number.isInteger(count) || count < 0 || count > 1_500_000) throw new Error('glTF index count out of bounds.')
  const compType = Number(acc.componentType)
  const elemBytes = compType === 5121 ? 1 : compType === 5123 ? 2 : compType === 5125 ? 4 : 0
  if (!elemBytes) throw new Error(`Unsupported glTF index componentType ${compType}.`)
  const baseOffset = Number(bv.byteOffset ?? 0) + Number(acc.byteOffset ?? 0)
  const stride = Number(bv.byteStride ?? elemBytes)
  const out = new Uint32Array(count)
  for (let i = 0; i < count; i++) {
    const off = baseOffset + i * stride
    if (off + elemBytes > bin.byteLength) throw new Error('glTF index accessor exceeds BIN chunk.')
    const idx =
      elemBytes === 1
        ? bin.getUint8(off)
        : elemBytes === 2
          ? bin.getUint16(off, true)
          : bin.getUint32(off, true)
    if (idx >= vertexCount) throw new Error(`glTF index ${idx} exceeds vertex count ${vertexCount}.`)
    out[i] = idx
  }
  return out
}

function computeVertexNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const normals = new Float32Array(positions.length)
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const i0 = indices[t]! * 3, i1 = indices[t + 1]! * 3, i2 = indices[t + 2]! * 3
    const ax = positions[i1]! - positions[i0]!, ay = positions[i1 + 1]! - positions[i0 + 1]!, az = positions[i1 + 2]! - positions[i0 + 2]!
    const bx = positions[i2]! - positions[i0]!, by = positions[i2 + 1]! - positions[i0 + 1]!, bz = positions[i2 + 2]! - positions[i0 + 2]!
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx
    for (const iv of [i0, i1, i2]) {
      normals[iv] = normals[iv]! + nx
      normals[iv + 1] = normals[iv + 1]! + ny
      normals[iv + 2] = normals[iv + 2]! + nz
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const len = Math.hypot(normals[i]!, normals[i + 1]!, normals[i + 2]!)
    if (len > 1e-12) {
      normals[i] = normals[i]! / len
      normals[i + 1] = normals[i + 1]! / len
      normals[i + 2] = normals[i + 2]! / len
    } else {
      normals[i + 2] = 1
    }
  }
  return normals
}

export function parseGlbSolidScene(input: string | Uint8Array): ParsedGlbSolidScene {
  const bytes = typeof input === 'string' ? decodeBase64ToBytes(input) : input
  if (bytes.byteLength < 20) throw new Error('GLB file is truncated (< 20 bytes).')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const magic = view.getUint32(0, true)
  const version = view.getUint32(4, true)
  const declaredLen = view.getUint32(8, true)
  if (magic !== GLB_MAGIC || version !== 2) {
    throw new Error('Invalid binary glTF 2.0 header.')
  }
  if (declaredLen > bytes.byteLength) {
    throw new Error('Declared GLB byte length exceeds payload.')
  }

  let offset = 12
  let gltf: any = null
  let binView: DataView | null = null
  const decoder = new TextDecoder('utf-8')

  while (offset + 8 <= declaredLen) {
    const chunkLen = view.getUint32(offset, true)
    const chunkType = view.getUint32(offset + 4, true)
    const payloadStart = offset + 8
    if (payloadStart + chunkLen > declaredLen) {
      throw new Error('GLB chunk exceeds container bounds.')
    }
    if (chunkType === CHUNK_JSON && !gltf) {
      const jsonBytes = bytes.subarray(payloadStart, payloadStart + chunkLen)
      gltf = JSON.parse(decoder.decode(jsonBytes))
    } else if (chunkType === CHUNK_BIN && !binView) {
      binView = new DataView(bytes.buffer, bytes.byteOffset + payloadStart, chunkLen)
    }
    offset = payloadStart + chunkLen
  }

  if (!gltf || typeof gltf !== 'object') {
    throw new Error('GLB container is missing JSON chunk.')
  }
  const bin = binView ?? new DataView(new ArrayBuffer(0))

  const meshesOut: GlbSolidMeshItem[] = []
  let sceneMinX = Infinity, sceneMinY = Infinity, sceneMinZ = Infinity
  let sceneMaxX = -Infinity, sceneMaxY = -Infinity, sceneMaxZ = -Infinity
  let totalVertices = 0
  let totalTriangles = 0

  const nodes: any[] = Array.isArray(gltf.nodes) ? gltf.nodes : []
  const sceneIdx = typeof gltf.scene === 'number' ? gltf.scene : 0
  const rootIndices: number[] = Array.isArray(gltf.scenes?.[sceneIdx]?.nodes)
    ? gltf.scenes[sceneIdx].nodes
    : nodes.map((_, idx) => idx)

  const visited = new Set<number>()

  const visitNode = (nodeIdx: number, parentWorld: Mat4, inheritedExtras: Record<string, any>) => {
    if (!Number.isInteger(nodeIdx) || nodeIdx < 0 || nodeIdx >= nodes.length || visited.has(nodeIdx)) return
    visited.add(nodeIdx)
    const node = nodes[nodeIdx]
    if (!node || typeof node !== 'object') return

    const world = multiplyMat4(parentWorld, nodeLocalMat4(node))
    const mergedExtras = {
      ...inheritedExtras,
      ...(node.extras && typeof node.extras === 'object' ? node.extras : {}),
    }

    if (typeof node.mesh === 'number' && gltf.meshes?.[node.mesh]) {
      const gltfMesh = gltf.meshes[node.mesh]
      const primitives: any[] = Array.isArray(gltfMesh.primitives) ? gltfMesh.primitives : []
      const nMat = normalMatrix3(world)

      for (let pIdx = 0; pIdx < primitives.length; pIdx++) {
        const prim = primitives[pIdx]
        if (!prim || (prim.mode !== undefined && prim.mode !== 4)) continue
        const posAccIdx = prim.attributes?.POSITION
        if (typeof posAccIdx !== 'number') continue
        const posRaw = readAccessorFloats(gltf, bin, posAccIdx)
        if (posRaw.numComponents !== 3 || posRaw.count === 0) continue

        const positions = new Float32Array(posRaw.count * 3)
        let minX = Infinity, minY = Infinity, minZ = Infinity
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
        let sx = 0, sy = 0, sz = 0

        for (let i = 0; i < posRaw.count; i++) {
          const lx = posRaw.values[i * 3]!, ly = posRaw.values[i * 3 + 1]!, lz = posRaw.values[i * 3 + 2]!
          const wx = world[0]! * lx + world[4]! * ly + world[8]! * lz + world[12]!
          const wy = world[1]! * lx + world[5]! * ly + world[9]! * lz + world[13]!
          const wz = world[2]! * lx + world[6]! * ly + world[10]! * lz + world[14]!
          positions[i * 3] = wx
          positions[i * 3 + 1] = wy
          positions[i * 3 + 2] = wz
          if (wx < minX) minX = wx; if (wx > maxX) maxX = wx
          if (wy < minY) minY = wy; if (wy > maxY) maxY = wy
          if (wz < minZ) minZ = wz; if (wz > maxZ) maxZ = wz
          sx += wx; sy += wy; sz += wz
        }

        let indices: Uint32Array
        if (typeof prim.indices === 'number') {
          indices = readAccessorIndices(gltf, bin, prim.indices, posRaw.count)
        } else {
          indices = new Uint32Array(posRaw.count)
          for (let i = 0; i < posRaw.count; i++) indices[i] = i
        }
        const triCount = Math.floor(indices.length / 3)
        if (triCount === 0) continue

        let normals: Float32Array
        if (typeof prim.attributes?.NORMAL === 'number') {
          const normRaw = readAccessorFloats(gltf, bin, prim.attributes.NORMAL)
          if (normRaw.numComponents === 3 && normRaw.count === posRaw.count) {
            normals = new Float32Array(posRaw.count * 3)
            for (let i = 0; i < posRaw.count; i++) {
              const nx0 = normRaw.values[i * 3]!, ny0 = normRaw.values[i * 3 + 1]!, nz0 = normRaw.values[i * 3 + 2]!
              const wx = nMat[0]! * nx0 + nMat[3]! * ny0 + nMat[6]! * nz0
              const wy = nMat[1]! * nx0 + nMat[4]! * ny0 + nMat[7]! * nz0
              const wz = nMat[2]! * nx0 + nMat[5]! * ny0 + nMat[8]! * nz0
              const len = Math.hypot(wx, wy, wz)
              if (len > 1e-12) {
                normals[i * 3] = wx / len
                normals[i * 3 + 1] = wy / len
                normals[i * 3 + 2] = wz / len
              } else {
                normals[i * 3 + 2] = 1
              }
            }
          } else {
            normals = computeVertexNormals(positions, indices)
          }
        } else {
          normals = computeVertexNormals(positions, indices)
        }

        const mat = typeof prim.material === 'number' ? gltf.materials?.[prim.material] : null
        const rawColor = mat?.pbrMetallicRoughness?.baseColorFactor
        const role = String(mergedExtras.optical_role ?? '').toLowerCase()
        const defaultRgba: [number, number, number, number] =
          role === 'lens'
            ? [0.35, 0.72, 0.96, 0.56]
            : role === 'mirror'
              ? [0.76, 0.82, 0.9, 0.92]
              : [0.58, 0.66, 0.76, 0.78]
        const rgba: [number, number, number, number] =
          Array.isArray(rawColor) && rawColor.length === 4 && rawColor.every(Number.isFinite)
            ? [
                Math.max(0, Math.min(1, Number(rawColor[0]))),
                Math.max(0, Math.min(1, Number(rawColor[1]))),
                Math.max(0, Math.min(1, Number(rawColor[2]))),
                Math.max(0.08, Math.min(1, Number(rawColor[3]))),
              ]
            : defaultRgba
        const alphaMode = String(mat?.alphaMode ?? '')
        const translucent = alphaMode === 'BLEND' || rgba[3] < 0.96 || role === 'lens'

        const elementId = String(mergedExtras.element_id ?? mergedExtras.observation_id ?? node.name ?? `node_${nodeIdx}`)
        const label = String(mergedExtras.label ?? node.name ?? gltfMesh.name ?? elementId)

        if (minX < sceneMinX) sceneMinX = minX; if (maxX > sceneMaxX) sceneMaxX = maxX
        if (minY < sceneMinY) sceneMinY = minY; if (maxY > sceneMaxY) sceneMaxY = maxY
        if (minZ < sceneMinZ) sceneMinZ = minZ; if (maxZ > sceneMaxZ) sceneMaxZ = maxZ
        totalVertices += posRaw.count
        totalTriangles += triCount

        meshesOut.push({
          id: `${nodeIdx}_${pIdx}`,
          nodeIndex: nodeIdx,
          elementId,
          label,
          opticalRole: String(mergedExtras.optical_role ?? ''),
          partClass: String(mergedExtras.part_class ?? ''),
          geometryKind: String(mergedExtras.geometry_kind ?? ''),
          geometryStatus: String(mergedExtras.geometry_status ?? ''),
          rgba,
          translucent,
          positions,
          normals,
          indices,
          triangleCount: triCount,
          vertexCount: posRaw.count,
          centroidMm: [sx / posRaw.count, sy / posRaw.count, sz / posRaw.count],
          boundsMinMm: [minX, minY, minZ],
          boundsMaxMm: [maxX, maxY, maxZ],
        })
      }
    }

    if (Array.isArray(node.children)) {
      for (const childIdx of node.children) {
        visitNode(Number(childIdx), world, mergedExtras)
      }
    }
  }

  const rootWorld = identityMat4()
  for (const rIdx of rootIndices) {
    visitNode(Number(rIdx), rootWorld, {})
  }

  if (!Number.isFinite(sceneMinX)) {
    sceneMinX = -10; sceneMinY = -10; sceneMinZ = -10
    sceneMaxX = 10; sceneMaxY = 10; sceneMaxZ = 10
  }
  const cx = (sceneMinX + sceneMaxX) / 2
  const cy = (sceneMinY + sceneMaxY) / 2
  const cz = (sceneMinZ + sceneMaxZ) / 2
  const radiusMm = Math.max(1, 0.5 * Math.hypot(sceneMaxX - sceneMinX, sceneMaxY - sceneMinY, sceneMaxZ - sceneMinZ))

  return {
    byteLength: bytes.byteLength,
    generator: String(gltf.asset?.generator ?? 'os-optics'),
    meshes: meshesOut,
    totalVertices,
    totalTriangles,
    boundsMinMm: [sceneMinX, sceneMinY, sceneMinZ],
    boundsMaxMm: [sceneMaxX, sceneMaxY, sceneMaxZ],
    centerMm: [cx, cy, cz],
    radiusMm,
  }
}
