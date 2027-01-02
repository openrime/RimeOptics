import { useEffect, useMemo, useRef, useState } from 'react'
import { useI18n } from './i18n'
import { parseGlbSolidScene, type GlbSolidMeshItem, type ParsedGlbSolidScene } from '../shared/glb-solid-scene'

interface BeamPolyline3D {
  id: string
  points: number[][]
  kind: string
}

function cameraAxesZUp(azimuthRad: number, elevationRad: number) {
  // World coordinate system: +Z is optical propagation or vertical bench normal; orbit smoothly with +Y/+Z awareness.
  // Use standard Z-up turntable: right in XY plane, up tilted toward +Z!
  const ca = Math.cos(azimuthRad), sa = Math.sin(azimuthRad)
  const ce = Math.cos(elevationRad), se = Math.sin(elevationRad)
  // viewDir points from target toward eye:
  const eyeDir: [number, number, number] = [ce * sa, -ce * ca, se]
  const right: [number, number, number] = [ca, sa, 0]
  const up: [number, number, number] = [-se * sa, se * ca, ce]
  // forward points from eye into scene (-eyeDir)
  const forward: [number, number, number] = [-eyeDir[0], -eyeDir[1], -eyeDir[2]]
  return { right, up, forward, eyeDir }
}

function orthoViewProjColMajor(
  target: readonly [number, number, number],
  azimuth: number,
  elevation: number,
  halfHeightMm: number,
  aspect: number,
  depthRadiusMm: number,
): Float32Array {
  const { right, up, forward } = cameraAxesZUp(azimuth, elevation)
  const halfW = Math.max(1e-3, halfHeightMm * aspect)
  const halfH = Math.max(1e-3, halfHeightMm)
  const depth = Math.max(10, depthRadiusMm * 4)

  const tx = -(right[0] * target[0] + right[1] * target[1] + right[2] * target[2])
  const ty = -(up[0] * target[0] + up[1] * target[1] + up[2] * target[2])
  const tz = -(forward[0] * target[0] + forward[1] * target[1] + forward[2] * target[2])

  // NDC: x = (right·(p-target))/halfW, y = (up·(p-target))/halfH, z = (forward·(p-target))/depth
  const m = new Float32Array(16)
  m[0] = right[0] / halfW; m[4] = right[1] / halfW; m[8] = right[2] / halfW; m[12] = tx / halfW
  m[1] = up[0] / halfH; m[5] = up[1] / halfH; m[9] = up[2] / halfH; m[13] = ty / halfH
  m[2] = forward[0] / depth; m[6] = forward[1] / depth; m[10] = forward[2] / depth; m[14] = tz / depth
  m[3] = 0; m[7] = 0; m[11] = 0; m[15] = 1
  return m
}

function effectiveColor(
  mesh: GlbSolidMeshItem,
  selectedId: string | undefined,
  assemblyStatus?: 'PASS' | 'WARNING' | 'FAIL',
): [number, number, number, number] {
  if (selectedId && mesh.elementId === selectedId) {
    return [0.98, 0.75, 0.14, Math.max(0.75, mesh.rgba[3])]
  }
  if (assemblyStatus === 'FAIL') return [0.92, 0.22, 0.28, 0.78]
  if (assemblyStatus === 'WARNING') return [0.96, 0.62, 0.12, 0.76]
  if (assemblyStatus === 'PASS') return [0.16, 0.78, 0.52, Math.max(0.58, mesh.rgba[3])]
  return mesh.rgba
}

/**
 * Converts a triangle index buffer (`gl.TRIANGLES`, 3 indices per face) into
 * deduplicated undirected edge index pairs (`gl.LINES`, 2 indices per segment):
 * `(a,b), (b,c), (c,a)` for each triangle.
 */
export function buildTriangleWireframeIndices(triangleIndices: ArrayLike<number>): Uint32Array {
  const seen = new Set<string>()
  const edges: number[] = []
  const triCount = Math.floor(triangleIndices.length / 3)
  const addEdge = (u: number, v: number) => {
    if (u === v) return
    const lo = u < v ? u : v
    const hi = u < v ? v : u
    const key = `${lo}:${hi}`
    if (seen.has(key)) return
    seen.add(key)
    edges.push(lo, hi)
  }
  for (let t = 0; t < triCount; t++) {
    const base = t * 3
    const a = triangleIndices[base]!
    const b = triangleIndices[base + 1]!
    const c = triangleIndices[base + 2]!
    addEdge(a, b)
    addEdge(b, c)
    addEdge(c, a)
  }
  return new Uint32Array(edges)
}

export function GlbSolidViewer({
  glbBase64,
  loading = false,
  error = null,
  beamLines = [],
  selectedId,
  assemblyStatusByElement,
  theme = 'dark',
  onSelect,
}: {
  glbBase64: string | null
  loading?: boolean
  error?: string | null
  beamLines?: BeamPolyline3D[]
  selectedId?: string
  assemblyStatusByElement?: Record<string, 'PASS' | 'WARNING' | 'FAIL'>
  theme?: 'light' | 'dark'
  onSelect?: (elementId: string) => void
}) {
  const { t } = useI18n()
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [dragMode, setDragMode] = useState<'orbit' | 'pan'>('orbit')
  const [azimuth, setAzimuth] = useState(0.72)
  const [elevation, setElevation] = useState(0.42)
  const [zoom, setZoom] = useState(1)
  const [panTarget, setPanTarget] = useState<[number, number, number] | null>(null)
  const [showWireOverlay, setShowWireOverlay] = useState(false)
  const [showBeams, setShowBeams] = useState(true)

  const parsed = useMemo<{ scene: ParsedGlbSolidScene | null; parseError: string | null }>(() => {
    if (!glbBase64) return { scene: null, parseError: null }
    try {
      return { scene: parseGlbSolidScene(glbBase64), parseError: null }
    } catch (e) {
      return { scene: null, parseError: e instanceof Error ? e.message : 'Failed to parse optical_scene.glb.' }
    }
  }, [glbBase64])

  const scene = parsed.scene
  const wireframeIndexMap = useMemo(() => {
    const map = new Map<GlbSolidMeshItem, Uint32Array>()
    if (!scene || !showWireOverlay) return map
    for (const mesh of scene.meshes) {
      map.set(mesh, buildTriangleWireframeIndices(mesh.indices))
    }
    return map
  }, [scene, showWireOverlay])
  const activeTarget: [number, number, number] = panTarget ?? scene?.centerMm ?? [0, 0, 0]
  const baseHalfHeight = Math.max(4, (scene?.radiusMm ?? 25) * 1.15)
  const halfHeightMm = baseHalfHeight / Math.max(0.08, zoom)

  useEffect(() => {
    setPanTarget(null)
    setZoom(1)
  }, [glbBase64])

  // Render via WebGL2 when available, with deterministic 2D painter's-algorithm lit canvas fallback
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !scene) return
    const width = canvas.width
    const height = canvas.height
    const aspect = width / Math.max(1, height)
    const { right, up, forward, eyeDir } = cameraAxesZUp(azimuth, elevation)
    const dark = theme === 'dark'

    let drewWebgl = false
    try {
      const gl = canvas.getContext('webgl2', { alpha: false, antialias: true, depth: true })
      if (gl) {
        const vsSrc = `#version 300 es
          layout(location=0) in vec3 aPos;
          layout(location=1) in vec3 aNorm;
          uniform mat4 uVP;
          out vec3 vNorm;
          void main() {
            vNorm = aNorm;
            gl_Position = uVP * vec4(aPos, 1.0);
          }`
        const fsSrc = `#version 300 es
          precision mediump float;
          in vec3 vNorm;
          uniform vec4 uColor;
          uniform vec3 uEyeDir;
          out vec4 outColor;
          void main() {
            vec3 n = normalize(vNorm);
            vec3 l1 = normalize(uEyeDir + vec3(0.35, 0.25, 0.75));
            float diff = abs(dot(n, l1)) * 0.65 + 0.32;
            float rim = pow(1.0 - min(1.0, abs(dot(n, normalize(uEyeDir)))), 2.2) * 0.28;
            vec3 rgb = min(vec3(1.0), uColor.rgb * diff + vec3(rim));
            outColor = vec4(rgb, uColor.a);
          }`
        const lineVs = `#version 300 es
          layout(location=0) in vec3 aPos;
          uniform mat4 uVP;
          void main() { gl_Position = uVP * vec4(aPos, 1.0); }`
        const lineFs = `#version 300 es
          precision mediump float;
          uniform vec4 uColor;
          out vec4 outColor;
          void main() { outColor = uColor; }`

        const compile = (type: number, src: string) => {
          const sh = gl.createShader(type)!
          gl.shaderSource(sh, src)
          gl.compileShader(sh)
          if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
            const log = gl.getShaderInfoLog(sh)
            gl.deleteShader(sh)
            throw new Error(log || 'Shader compile error')
          }
          return sh
        }
        const link = (vs: string, fs: string) => {
          const prog = gl.createProgram()!
          const s1 = compile(gl.VERTEX_SHADER, vs)
          const s2 = compile(gl.FRAGMENT_SHADER, fs)
          gl.attachShader(prog, s1)
          gl.attachShader(prog, s2)
          gl.linkProgram(prog)
          gl.deleteShader(s1)
          gl.deleteShader(s2)
          if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
            gl.deleteProgram(prog)
            throw new Error('Program link error')
          }
          return prog
        }

        const meshProg = link(vsSrc, fsSrc)
        const lineProg = link(lineVs, lineFs)
        const vp = orthoViewProjColMajor(activeTarget, azimuth, elevation, halfHeightMm, aspect, scene.radiusMm)

        gl.viewport(0, 0, width, height)
        gl.clearColor(dark ? 0.063 : 0.965, dark ? 0.094 : 0.976, dark ? 0.145 : 0.992, 1.0)
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
        gl.enable(gl.DEPTH_TEST)
        gl.depthFunc(gl.LEQUAL)

        // Sort meshes: opaque first, then translucent back-to-front along camera forward
        const withDepth = scene.meshes.map(m => ({
          mesh: m,
          depth: forward[0] * m.centroidMm[0] + forward[1] * m.centroidMm[1] + forward[2] * m.centroidMm[2],
          color: effectiveColor(m, selectedId, assemblyStatusByElement?.[m.elementId]),
        }))
        const opaques = withDepth.filter(x => !x.mesh.translucent && x.color[3] >= 0.96)
        const translucents = withDepth
          .filter(x => x.mesh.translucent || x.color[3] < 0.96)
          .sort((a, b) => b.depth - a.depth)

        gl.useProgram(meshProg)
        gl.uniformMatrix4fv(gl.getUniformLocation(meshProg, 'uVP'), false, vp)
        gl.uniform3f(gl.getUniformLocation(meshProg, 'uEyeDir'), eyeDir[0], eyeDir[1], eyeDir[2])
        const uCol = gl.getUniformLocation(meshProg, 'uColor')

        const drawMeshList = (items: typeof withDepth, blend: boolean) => {
          if (blend) {
            gl.enable(gl.BLEND)
            gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)
            gl.depthMask(false)
          } else {
            gl.disable(gl.BLEND)
            gl.depthMask(true)
          }
          for (const item of items) {
            const vao = gl.createVertexArray()!
            gl.bindVertexArray(vao)
            const posBuf = gl.createBuffer()!
            gl.bindBuffer(gl.ARRAY_BUFFER, posBuf)
            gl.bufferData(gl.ARRAY_BUFFER, item.mesh.positions, gl.STATIC_DRAW)
            gl.enableVertexAttribArray(0)
            gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0)

            const normBuf = gl.createBuffer()!
            gl.bindBuffer(gl.ARRAY_BUFFER, normBuf)
            gl.bufferData(gl.ARRAY_BUFFER, item.mesh.normals, gl.STATIC_DRAW)
            gl.enableVertexAttribArray(1)
            gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0)

            const drawIndices = showWireOverlay
              ? (wireframeIndexMap.get(item.mesh) ?? buildTriangleWireframeIndices(item.mesh.indices))
              : item.mesh.indices
            const idxBuf = gl.createBuffer()!
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf)
            gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, drawIndices, gl.STATIC_DRAW)

            gl.uniform4f(uCol, item.color[0], item.color[1], item.color[2], item.color[3])
            gl.drawElements(
              showWireOverlay ? gl.LINES : gl.TRIANGLES,
              drawIndices.length,
              gl.UNSIGNED_INT,
              0,
            )

            gl.deleteBuffer(posBuf)
            gl.deleteBuffer(normBuf)
            gl.deleteBuffer(idxBuf)
            gl.deleteVertexArray(vao)
          }
        }

        drawMeshList(opaques, false)
        if (showBeams && beamLines.length > 0) {
          gl.useProgram(lineProg)
          gl.uniformMatrix4fv(gl.getUniformLocation(lineProg, 'uVP'), false, vp)
          const lCol = gl.getUniformLocation(lineProg, 'uColor')
          gl.enable(gl.BLEND)
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)
          gl.depthMask(false)
          for (const line of beamLines) {
            if (line.points.length < 2) continue
            const flat = new Float32Array(line.points.length * 3)
            for (let i = 0; i < line.points.length; i++) {
              flat[i * 3] = line.points[i]![0]!
              flat[i * 3 + 1] = line.points[i]![1]!
              flat[i * 3 + 2] = line.points[i]![2]!
            }
            const vao = gl.createVertexArray()!
            gl.bindVertexArray(vao)
            const buf = gl.createBuffer()!
            gl.bindBuffer(gl.ARRAY_BUFFER, buf)
            gl.bufferData(gl.ARRAY_BUFFER, flat, gl.STATIC_DRAW)
            gl.enableVertexAttribArray(0)
            gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0)
            if (line.kind === 'chief') gl.uniform4f(lCol, 0.98, 0.56, 0.14, 0.92)
            else gl.uniform4f(lCol, 0.22, 0.78, 0.98, 0.68)
            gl.drawArrays(gl.LINE_STRIP, 0, line.points.length)
            gl.deleteBuffer(buf)
            gl.deleteVertexArray(vao)
          }
          gl.useProgram(meshProg)
        }
        drawMeshList(translucents, true)
        gl.depthMask(true)
        gl.deleteProgram(meshProg)
        gl.deleteProgram(lineProg)
        drewWebgl = true
      }
    } catch {
      drewWebgl = false
    }

    if (!drewWebgl) {
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.fillStyle = dark ? '#101826' : '#f6f9fc'
      ctx.fillRect(0, 0, width, height)
      const scalePx = (height * 0.5) / Math.max(1e-3, halfHeightMm)
      const proj = (x: number, y: number, z: number): [number, number, number] => {
        const dx = x - activeTarget[0], dy = y - activeTarget[1], dz = z - activeTarget[2]
        const u = right[0] * dx + right[1] * dy + right[2] * dz
        const v = up[0] * dx + up[1] * dy + up[2] * dz
        const w = forward[0] * dx + forward[1] * dy + forward[2] * dz
        return [width * 0.5 + u * scalePx, height * 0.5 - v * scalePx, w]
      }

      interface DrawTri {
        depth: number
        p0: [number, number]
        p1: [number, number]
        p2: [number, number]
        fill: string
        stroke: string
      }
      const tris: DrawTri[] = []
      const lx = eyeDir[0] + 0.3, ly = eyeDir[1] + 0.2, lz = eyeDir[2] + 0.7
      const lLen = Math.hypot(lx, ly, lz) || 1

      for (const m of scene.meshes) {
        const col = effectiveColor(m, selectedId, assemblyStatusByElement?.[m.elementId])
        const stride = Math.max(1, Math.ceil(m.triangleCount / 3500))
        for (let tIdx = 0; tIdx < m.triangleCount; tIdx += stride) {
          const i0 = m.indices[tIdx * 3]! * 3
          const i1 = m.indices[tIdx * 3 + 1]! * 3
          const i2 = m.indices[tIdx * 3 + 2]! * 3
          const a = proj(m.positions[i0]!, m.positions[i0 + 1]!, m.positions[i0 + 2]!)
          const b = proj(m.positions[i1]!, m.positions[i1 + 1]!, m.positions[i1 + 2]!)
          const c = proj(m.positions[i2]!, m.positions[i2 + 1]!, m.positions[i2 + 2]!)
          const nx = m.normals[i0]!, ny = m.normals[i0 + 1]!, nz = m.normals[i0 + 2]!
          const diff = Math.abs((nx * lx + ny * ly + nz * lz) / lLen) * 0.65 + 0.35
          const r = Math.min(255, Math.round(col[0] * 255 * diff))
          const g = Math.min(255, Math.round(col[1] * 255 * diff))
          const bl = Math.min(255, Math.round(col[2] * 255 * diff))
          tris.push({
            depth: (a[2] + b[2] + c[2]) / 3,
            p0: [a[0], a[1]],
            p1: [b[0], b[1]],
            p2: [c[0], c[1]],
            fill: `rgba(${r},${g},${bl},${col[3].toFixed(2)})`,
            stroke: `rgba(${r},${g},${bl},${Math.min(1, col[3] + 0.15).toFixed(2)})`,
          })
        }
      }
      tris.sort((a, b) => b.depth - a.depth)
      for (const tr of tris) {
        ctx.beginPath()
        ctx.moveTo(tr.p0[0], tr.p0[1])
        ctx.lineTo(tr.p1[0], tr.p1[1])
        ctx.lineTo(tr.p2[0], tr.p2[1])
        ctx.closePath()
        if (!showWireOverlay) {
          ctx.fillStyle = tr.fill
          ctx.fill()
        } else {
          ctx.strokeStyle = tr.stroke
          ctx.lineWidth = 0.8
          ctx.stroke()
        }
      }
      if (showBeams) {
        for (const line of beamLines) {
          if (line.points.length < 2) continue
          ctx.beginPath()
          line.points.forEach((pt, idx) => {
            const [sx, sy] = proj(pt[0]!, pt[1]!, pt[2]!)
            if (idx === 0) ctx.moveTo(sx, sy)
            else ctx.lineTo(sx, sy)
          })
          ctx.strokeStyle = line.kind === 'chief' ? 'rgba(249,145,36,0.9)' : 'rgba(56,189,248,0.68)'
          ctx.lineWidth = line.kind === 'chief' ? 1.6 : 1.1
          ctx.stroke()
        }
      }
    }
  }, [scene, azimuth, elevation, halfHeightMm, activeTarget, selectedId, assemblyStatusByElement, theme, showWireOverlay, showBeams, beamLines])

  const dragStateRef = useRef<{ startX: number; startY: number; lastX: number; lastY: number; moved: boolean; button: number } | null>(null)

  const handleCanvasClick = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current
    if (!canvas || !scene || !onSelect) return
    const rect = canvas.getBoundingClientRect()
    if (!(rect.width > 0 && rect.height > 0)) return
    const uPx = ((clientX - rect.left) / rect.width) * canvas.width
    const vPx = ((clientY - rect.top) / rect.height) * canvas.height
    const scalePx = (canvas.height * 0.5) / Math.max(1e-3, halfHeightMm)
    const { right, up } = cameraAxesZUp(azimuth, elevation)

    let bestId: string | null = null
    let bestDist = Infinity
    for (const m of scene.meshes) {
      const dx = m.centroidMm[0] - activeTarget[0]
      const dy = m.centroidMm[1] - activeTarget[1]
      const dz = m.centroidMm[2] - activeTarget[2]
      const sx = canvas.width * 0.5 + (right[0] * dx + right[1] * dy + right[2] * dz) * scalePx
      const sy = canvas.height * 0.5 - (up[0] * dx + up[1] * dy + up[2] * dz) * scalePx
      const radMm = 0.5 * Math.hypot(
        m.boundsMaxMm[0] - m.boundsMinMm[0],
        m.boundsMaxMm[1] - m.boundsMinMm[1],
        m.boundsMaxMm[2] - m.boundsMinMm[2],
      )
      const hitRadiusPx = Math.max(16, radMm * scalePx)
      const d = Math.hypot(uPx - sx, vPx - sy)
      if (d <= hitRadiusPx && d < bestDist) {
        bestDist = d
        bestId = m.elementId
      }
    }
    if (bestId) onSelect(bestId)
  }

  // +Z up axis triad projection for SVG HUD overlay
  const triad = useMemo(() => {
    const { right, up } = cameraAxesZUp(azimuth, elevation)
    const arm = 22
    return [
      { label: '+X', col: '#ef4444', dx: right[0] * arm, dy: -up[0] * arm },
      { label: '+Y', col: '#22c55e', dx: right[1] * arm, dy: -up[1] * arm },
      { label: '+Z', col: '#38bdf8', dx: right[2] * arm, dy: -up[2] * arm },
    ]
  }, [azimuth, elevation])

  if (loading) {
    return <div className="analysis-loading-card" role="status">{t('p3.glbLoading')}</div>
  }
  if (error || parsed.parseError) {
    return <p className="warning">{error ?? parsed.parseError}</p>
  }
  if (!scene) {
    return <p className="source-note">{t('p3.glbUnavailable')}</p>
  }

  const uniqueElements = Array.from(
    new Map(scene.meshes.map(m => [m.elementId, m])).values(),
  )

  return (
    <div className="glb-solid-viewer">
      <div className="plot-controls">
        <div className="plot-mode-group" role="group" aria-label={t('layout.dragMode')}>
          <button type="button" aria-pressed={dragMode === 'orbit'} onClick={() => setDragMode('orbit')}>
            {t('layout.modeOrbit')}
          </button>
          <button type="button" aria-pressed={dragMode === 'pan'} onClick={() => setDragMode('pan')}>
            {t('layout.modePan')}
          </button>
        </div>
        <button type="button" onClick={() => setZoom(z => Math.min(40, z * 1.4))}>{t('layout.zoomIn')}</button>
        <button type="button" onClick={() => setZoom(z => Math.max(0.15, z / 1.4))}>{t('layout.zoomOut')}</button>
        <button
          type="button"
          onClick={() => {
            setAzimuth(0.72)
            setElevation(0.42)
            setZoom(1)
            setPanTarget(null)
          }}
        >
          {t('layout.fit')}
        </button>
        <label className="plot-toggle">
          <input type="checkbox" checked={showBeams} onChange={e => setShowBeams(e.target.checked)} />
          {t('layout.showRays')}
        </label>
        <label className="plot-toggle">
          <input type="checkbox" checked={showWireOverlay} onChange={e => setShowWireOverlay(e.target.checked)} />
          {t('p3.glbWireframe')}
        </label>
        <span className="spec-pill">
          {`${uniqueElements.length} solids · ${scene.totalTriangles} tris · ${(scene.byteLength / 1024).toFixed(1)} KiB`}
        </span>
      </div>

      <div className="glb-canvas-stage" style={{ position: 'relative' }}>
        <canvas
          ref={canvasRef}
          className="glb-solid-canvas"
          width={860}
          height={340}
          aria-label={t('p3.glbAria')}
          onContextMenu={e => e.preventDefault()}
          onWheel={e => {
            e.preventDefault()
            const factor = Math.exp(-Math.max(-180, Math.min(180, e.deltaY)) * 0.0025)
            setZoom(z => Math.max(0.15, Math.min(40, z * factor)))
          }}
          onPointerDown={e => {
            e.currentTarget.setPointerCapture(e.pointerId)
            dragStateRef.current = {
              startX: e.clientX,
              startY: e.clientY,
              lastX: e.clientX,
              lastY: e.clientY,
              moved: false,
              button: e.button,
            }
          }}
          onPointerMove={e => {
            const st = dragStateRef.current
            if (!st) return
            const dx = e.clientX - st.lastX
            const dy = e.clientY - st.lastY
            if (Math.hypot(e.clientX - st.startX, e.clientY - st.startY) > 3) st.moved = true
            st.lastX = e.clientX
            st.lastY = e.clientY
            const usePan = st.button === 1 || st.button === 2 || e.shiftKey || dragMode === 'pan'
            if (!usePan) {
              setAzimuth(a => a - dx * 0.01)
              setElevation(el => Math.max(-1.48, Math.min(1.48, el + dy * 0.01)))
            } else {
              const { right, up } = cameraAxesZUp(azimuth, elevation)
              const mmPerPx = (halfHeightMm * 2) / Math.max(1, e.currentTarget.clientHeight)
              const du = -dx * mmPerPx
              const dv = dy * mmPerPx
              setPanTarget(prev => {
                const cur = prev ?? scene.centerMm
                return [
                  cur[0] + right[0] * du + up[0] * dv,
                  cur[1] + right[1] * du + up[1] * dv,
                  cur[2] + right[2] * du + up[2] * dv,
                ]
              })
            }
          }}
          onPointerUp={e => {
            const st = dragStateRef.current
            dragStateRef.current = null
            try { e.currentTarget.releasePointerCapture(e.pointerId) } catch {}
            if (st && !st.moved && st.button === 0) {
              handleCanvasClick(e.clientX, e.clientY)
            }
          }}
        />
        <svg
          className="glb-triad-hud"
          viewBox="0 0 80 80"
          width={68}
          height={68}
          aria-hidden="true"
          style={{ position: 'absolute', left: 10, bottom: 10, pointerEvents: 'none' }}
        >
          <circle cx={40} cy={40} r={32} fill="rgba(15,23,42,0.52)" stroke="rgba(148,163,184,0.35)" />
          {triad.map(ax => (
            <g key={ax.label}>
              <line x1={40} y1={40} x2={40 + ax.dx} y2={40 + ax.dy} stroke={ax.col} strokeWidth={2} strokeLinecap="round" />
              <text x={40 + ax.dx * 1.28} y={43 + ax.dy * 1.28} textAnchor="middle" fill={ax.col} fontSize={8.5} fontWeight={700}>
                {ax.label}
              </text>
            </g>
          ))}
        </svg>
      </div>

      <div className="preset-bar glb-element-chips">
        {uniqueElements.slice(0, 18).map(m => {
          const active = selectedId === m.elementId
          return (
            <button
              key={m.elementId}
              type="button"
              className={`chip ${active ? 'chip-active' : ''}`}
              onClick={() => {
                onSelect?.(m.elementId)
                setPanTarget(m.centroidMm)
              }}
            >
              {`${m.elementId}${m.geometryStatus ? ` (${m.geometryStatus})` : ''}`}
            </button>
          )
        })}
      </div>
    </div>
  )
}
