import { validChromaticResult, validSensorResult, vector } from './science-shapes'
export type NativeData = Record<string, any>

export function mtfSeries(data: NativeData) {
  if (!validSensorResult(data)) throw new Error('Malformed sensor scientific fields.')
  return (data?.positions ?? []).flatMap((p: NativeData) => (p.fields ?? []).flatMap((f: NativeData) => ['meridional', 'sagittal'].map(axis => ({
    label: `${f.field_id} · shift ${p.sensor_shift_mm} mm · ${axis}`,
    points: (f.mtf ?? []).map((m: NativeData) => ({ x: m.frequency_cyc_per_mm, quantity: m[axis] }))
  })))) as { label: string; points: { x: number; quantity: NativeData }[] }[]
}

export function quantityText(q: NativeData | undefined): string {
  if (!q) return 'Unavailable'
  return `${q.status ?? 'Unknown'} · ${q.value ?? 'no certified value'} ${q.unit ?? ''} · ${q.cause ?? ''} ${q.reason ?? ''} · convergence ${q.numerical?.converged === true ? 'checked / passed' : q.numerical?.converged === false ? 'not passed' : 'not checked'}`
}

export function mtfPaths(data: NativeData) {
  const series = mtfSeries(data), max = Math.max(1, ...series.flatMap(s => s.points.map(p => p.x)))
  return series.map(s => ({ ...s, path: s.points.map(p => Number.isFinite(p.quantity?.value) ? `${50 + p.x / max * 620},${235 - p.quantity.value * 200}` : null) }))
}

export interface FieldCoordinateMeta {
  fieldId: string
  angleDeg: number
  azimuthDeg: number
  signedAngleDeg: number
  diameterKey: number
}

function normalizeAzimuth(deg: number): number {
  const mod = ((deg % 360) + 360) % 360
  return Math.abs(mod - 360) < 1e-6 ? 0 : mod
}

export function sensorFieldCoordinates(fieldsSpec: NativeData[] | undefined, fallbackIds: string[] = []): {
  byId: Map<string, FieldCoordinateMeta>
  singleDiameter: boolean
} {
  const raw = Array.isArray(fieldsSpec) && fieldsSpec.length > 0
    ? fieldsSpec
    : fallbackIds.map((id, idx) => ({ field_id: id, angle_deg: idx, azimuth_deg: 0 }))
  const entries: FieldCoordinateMeta[] = []
  const diameters = new Set<number>()
  for (const [idx, f] of raw.entries()) {
    const fieldId = typeof f?.field_id === 'string' ? f.field_id : `field-${idx}`
    const angleDeg = Number.isFinite(f?.angle_deg) ? Number(f.angle_deg) : idx
    const azimuthDeg = Number.isFinite(f?.azimuth_deg) ? Number(f.azimuth_deg) : 0
    const norm = normalizeAzimuth(azimuthDeg)
    const opposite = norm >= 180 - 1e-6
    const baseAxis = Math.round((opposite ? norm - 180 : norm) * 1000) / 1000
    if (angleDeg > 1e-9) diameters.add(baseAxis)
    const signedAngleDeg = opposite ? -angleDeg : angleDeg
    entries.push({ fieldId, angleDeg, azimuthDeg, signedAngleDeg, diameterKey: baseAxis })
  }
  const singleDiameter = diameters.size <= 1
  const byId = new Map<string, FieldCoordinateMeta>()
  for (const e of entries) byId.set(e.fieldId, e)
  return { byId, singleDiameter }
}

export interface DistortionCurvePoint {
  fieldId: string
  xDeg: number
  angleDeg: number
  azimuthDeg: number
  idealRadiusMm: number | null
  pct: number | null
  onAxis: boolean
  quantity: NativeData | undefined
}

export interface DistortionCurveSeries {
  label: string
  shiftMm: number
  signedAxis: boolean
  points: DistortionCurvePoint[]
}

export function distortionSeries(data: NativeData): DistortionCurveSeries[] {
  if (!validSensorResult(data)) throw new Error('Malformed sensor scientific fields.')
  const positions: NativeData[] = data?.positions ?? []
  const fallbackIds = positions[0]?.fields?.map((f: NativeData) => String(f.field_id)) ?? []
  const { byId, singleDiameter } = sensorFieldCoordinates(data?.fields ?? data?.sensor_request?.fields, fallbackIds)

  return positions.flatMap((pos: NativeData): DistortionCurveSeries[] => {
    const pFields: NativeData[] = pos.fields ?? []
    if (singleDiameter) {
      const points: DistortionCurvePoint[] = pFields.map((f: NativeData, idx: number) => {
        const meta = byId.get(f.field_id) ?? { fieldId: f.field_id, angleDeg: idx, azimuthDeg: 0, signedAngleDeg: idx, diameterKey: 0 }
        const q = f.distortion?.measured_focal_length
        const ideal = vector(q?.ideal_mm, 2) ? Math.hypot(q.ideal_mm[0], q.ideal_mm[1]) : (meta.angleDeg === 0 ? 0 : null)
        const onAxis = q?.reason === 'ON_AXIS' || meta.angleDeg === 0 && !Number.isFinite(q?.value)
        const pct = Number.isFinite(q?.value) ? Number(q.value) * 100 : null
        return {
          fieldId: f.field_id,
          xDeg: meta.signedAngleDeg,
          angleDeg: meta.angleDeg,
          azimuthDeg: meta.azimuthDeg,
          idealRadiusMm: ideal,
          pct,
          onAxis,
          quantity: q,
        }
      }).sort((a, b) => a.xDeg - b.xDeg)
      return [{ label: `shift ${pos.sensor_shift_mm} mm`, shiftMm: pos.sensor_shift_mm, signedAxis: true, points }]
    }

    const azimuthGroups = new Map<number, NativeData[]>()
    const onAxisFields: NativeData[] = []
    for (const f of pFields) {
      const meta = byId.get(f.field_id)
      if (!meta || meta.angleDeg <= 1e-9) {
        onAxisFields.push(f)
      } else {
        const az = Math.round(normalizeAzimuth(meta.azimuthDeg) * 100) / 100
        const arr = azimuthGroups.get(az) ?? []
        arr.push(f)
        azimuthGroups.set(az, arr)
      }
    }
    if (azimuthGroups.size === 0) {
      return [{
        label: `shift ${pos.sensor_shift_mm} mm`,
        shiftMm: pos.sensor_shift_mm,
        signedAxis: false,
        points: onAxisFields.map(f => ({
          fieldId: f.field_id,
          xDeg: 0,
          angleDeg: 0,
          azimuthDeg: 0,
          idealRadiusMm: 0,
          pct: Number.isFinite(f.distortion?.measured_focal_length?.value) ? Number(f.distortion.measured_focal_length.value) * 100 : null,
          onAxis: true,
          quantity: f.distortion?.measured_focal_length,
        })),
      }]
    }
    return [...azimuthGroups.entries()].sort((a, b) => a[0] - b[0]).map(([az, group]) => {
      const combined = [...onAxisFields, ...group]
      const points: DistortionCurvePoint[] = combined.map((f: NativeData) => {
        const meta = byId.get(f.field_id) ?? { fieldId: f.field_id, angleDeg: 0, azimuthDeg: az, signedAngleDeg: 0, diameterKey: az }
        const q = f.distortion?.measured_focal_length
        const ideal = vector(q?.ideal_mm, 2) ? Math.hypot(q.ideal_mm[0], q.ideal_mm[1]) : (meta.angleDeg === 0 ? 0 : null)
        const onAxis = q?.reason === 'ON_AXIS' || meta.angleDeg === 0 && !Number.isFinite(q?.value)
        const pct = Number.isFinite(q?.value) ? Number(q.value) * 100 : null
        return {
          fieldId: f.field_id,
          xDeg: meta.angleDeg,
          angleDeg: meta.angleDeg,
          azimuthDeg: az,
          idealRadiusMm: ideal,
          pct,
          onAxis,
          quantity: q,
        }
      }).sort((a, b) => a.xDeg - b.xDeg)
      return {
        label: `shift ${pos.sensor_shift_mm} mm · az ${az}°`,
        shiftMm: pos.sensor_shift_mm,
        signedAxis: false,
        points,
      }
    })
  })
}

export interface GridDistortionSample {
  fieldId: string
  idealMm: [number, number]
  actualMm: [number, number]
  deltaMm: [number, number]
  pct: number | null
  onAxis: boolean
  chiefHitMm: [number, number] | null
}

export interface GridDistortionMesh {
  samples: GridDistortionSample[]
  idealLines: [number, number][][]
  actualLines: [number, number][][]
  maxExtentMm: number
  maxAbsPct: number | null
}

export function gridDistortionMesh(data: NativeData, positionIndex = 0): GridDistortionMesh {
  if (!validSensorResult(data)) throw new Error('Malformed sensor scientific fields.')
  const pos = (data?.positions ?? [])[positionIndex]
  const specById = new Map<string, { angleDeg: number; azimuthDeg: number }>()
  for (const listCandidate of [data?.sensor_request?.fields, data?.fields]) {
    if (!Array.isArray(listCandidate)) continue
    for (const f of listCandidate) {
      if (typeof f?.field_id === 'string' && Number.isFinite(f?.angle_deg) && Number.isFinite(f?.azimuth_deg)) {
        specById.set(f.field_id, { angleDeg: Number(f.angle_deg), azimuthDeg: Number(f.azimuth_deg) })
      }
    }
  }

  const fieldTau = (fieldId: string, rawField?: NativeData): [number, number] | null => {
    const angleDeg = rawField && Number.isFinite(rawField.angle_deg)
      ? Number(rawField.angle_deg)
      : specById.get(fieldId)?.angleDeg
    const azimuthDeg = rawField && Number.isFinite(rawField.azimuth_deg)
      ? Number(rawField.azimuth_deg)
      : specById.get(fieldId)?.azimuthDeg
    if (angleDeg === undefined || azimuthDeg === undefined || Math.abs(angleDeg) >= 89.9) return null
    const r = Math.tan(angleDeg * Math.PI / 180)
    if (!Number.isFinite(r)) return null
    const az = azimuthDeg * Math.PI / 180
    return [r * Math.cos(az), r * Math.sin(az)]
  }

  interface GridTopoNode {
    fieldId: string
    order: number
    sample: GridDistortionSample | null
    rawIdealMm: [number, number] | null
    tau: [number, number] | null
    topoMm: [number, number] | null
  }

  const samples: GridDistortionSample[] = []
  const allNodes: GridTopoNode[] = []
  const seenIds = new Set<string>()

  for (const f of pos?.fields ?? []) {
    const fieldId = String(f.field_id)
    seenIds.add(fieldId)
    const q = f.distortion?.measured_focal_length
    const chief = vector(f.chief_ray?.value, 2) ? ([f.chief_ray.value[0], f.chief_ray.value[1]] as [number, number]) : null
    const rawIdealMm: [number, number] | null = vector(q?.ideal_mm, 2) ? [q.ideal_mm[0], q.ideal_mm[1]] : null
    const tau = fieldTau(fieldId, f)
    let sample: GridDistortionSample | null = null
    if (rawIdealMm && vector(q?.displacement_mm, 2)) {
      const actualMm: [number, number] = [q.displacement_mm[0], q.displacement_mm[1]]
      sample = {
        fieldId,
        idealMm: rawIdealMm,
        actualMm,
        deltaMm: [actualMm[0] - rawIdealMm[0], actualMm[1] - rawIdealMm[1]],
        pct: Number.isFinite(q?.value) ? Number(q.value) * 100 : null,
        onAxis: false,
        chiefHitMm: chief,
      }
      samples.push(sample)
    } else if (q?.reason === 'ON_AXIS') {
      sample = {
        fieldId,
        idealMm: [0, 0],
        actualMm: [0, 0],
        deltaMm: [0, 0],
        pct: null,
        onAxis: true,
        chiefHitMm: chief,
      }
      samples.push(sample)
    }
    allNodes.push({
      fieldId,
      order: allNodes.length,
      sample,
      rawIdealMm,
      tau,
      topoMm: sample ? sample.idealMm : rawIdealMm,
    })
  }

  if (pos) {
    for (const [fieldId] of specById) {
      if (!seenIds.has(fieldId)) {
        allNodes.push({
          fieldId,
          order: allNodes.length,
          sample: null,
          rawIdealMm: null,
          tau: fieldTau(fieldId),
          topoMm: null,
        })
      }
    }
  }

  // Reconstruct missing F-Tan(theta) topological slots so occluded intermediate fields split polylines instead of being bridged.
  const anchors = allNodes.filter(n => n.topoMm !== null && n.tau !== null && Math.hypot(n.tau[0], n.tau[1]) > 1e-9)
  let sxx = 0, sxy = 0, syy = 0, ux = 0, uy = 0, vx = 0, vy = 0
  for (const a of anchors) {
    const [tx, ty] = a.tau!
    const [iu, iv] = a.topoMm!
    sxx += tx * tx
    sxy += tx * ty
    syy += ty * ty
    ux += tx * iu
    uy += ty * iu
    vx += tx * iv
    vy += ty * iv
  }
  const tr = sxx + syy
  const det = sxx * syy - sxy * sxy
  const eflScale = Number.isFinite(data?.focal_length?.value) && Number(data.focal_length.value) > 0 ? Number(data.focal_length.value) : 1
  const projectTau = ([tx, ty]: [number, number]): [number, number] => {
    if (tr > 1e-18 && det > 1e-12 * tr * tr) {
      const m00 = (syy * ux - sxy * uy) / det
      const m01 = (-sxy * ux + sxx * uy) / det
      const m10 = (syy * vx - sxy * vy) / det
      const m11 = (-sxy * vx + sxx * vy) / det
      return [m00 * tx + m01 * ty, m10 * tx + m11 * ty]
    }
    if (tr > 1e-18) {
      let dot = 0, cross = 0
      for (const a of anchors) {
        dot += a.tau![0] * a.topoMm![0] + a.tau![1] * a.topoMm![1]
        cross += a.tau![0] * a.topoMm![1] - a.tau![1] * a.topoMm![0]
      }
      const ca = dot / tr, cb = cross / tr
      return [ca * tx - cb * ty, cb * tx + ca * ty]
    }
    return [eflScale * tx, eflScale * ty]
  }
  for (const node of allNodes) {
    if (node.topoMm === null && node.tau !== null) {
      node.topoMm = projectTau(node.tau)
    }
  }

  const maxExtentMm = Math.max(
    1e-3,
    ...samples.flatMap(s => [Math.abs(s.idealMm[0]), Math.abs(s.idealMm[1]), Math.abs(s.actualMm[0]), Math.abs(s.actualMm[1])]),
  )
  const validPcts = samples.map(s => s.pct).filter((v): v is number => v !== null && Number.isFinite(v))
  const maxAbsPct = validPcts.length ? Math.max(...validPcts.map(Math.abs)) : null

  const idealLines: [number, number][][] = []
  const actualLines: [number, number][][] = []
  const pushContiguousSegments = (ordered: GridTopoNode[]) => {
    let run: GridDistortionSample[] = []
    const flush = () => {
      if (run.length >= 2) {
        idealLines.push(run.map(s => s.idealMm))
        actualLines.push(run.map(s => s.actualMm))
      }
      run = []
    }
    for (const node of ordered) {
      if (node.sample) run.push(node.sample)
      else flush()
    }
    flush()
  }

  const topoComplete = allNodes.length > 0 && allNodes.every(n => n.topoMm !== null)
  const topoNodes = allNodes.filter(n => n.topoMm !== null)
  const maxTopoExtent = Math.max(
    maxExtentMm,
    ...topoNodes.flatMap(n => [Math.abs(n.topoMm![0]), Math.abs(n.topoMm![1])]),
  )
  // Group into 2D grid rows (shared ideal v) and columns (shared ideal u) across the full requested field topology.
  const tol = Math.max(1e-4, maxTopoExtent * 0.015)
  const clusterAxis = (axis: 0 | 1) => {
    const groups: GridTopoNode[][] = []
    const sorted = [...topoNodes].sort((a, b) => a.topoMm![axis] - b.topoMm![axis] || a.order - b.order)
    for (const node of sorted) {
      const last = groups[groups.length - 1]
      if (!last || Math.abs(node.topoMm![axis] - last[0].topoMm![axis]) > tol) groups.push([node])
      else last.push(node)
    }
    return groups
  }
  const cols = topoComplete ? clusterAxis(0) : []
  const rows = topoComplete ? clusterAxis(1) : []
  if (cols.length >= 2 && rows.length >= 2) {
    for (const col of cols) {
      if (col.length >= 2) {
        const ordered = [...col].sort((a, b) => a.topoMm![1] - b.topoMm![1] || a.order - b.order)
        pushContiguousSegments(ordered)
      }
    }
    for (const row of rows) {
      if (row.length >= 2) {
        const ordered = [...row].sort((a, b) => a.topoMm![0] - b.topoMm![0] || a.order - b.order)
        pushContiguousSegments(ordered)
      }
    }
  } else if (samples.length >= 2) {
    if (topoComplete) {
      const spanU = Math.max(...allNodes.map(n => n.topoMm![0])) - Math.min(...allNodes.map(n => n.topoMm![0]))
      const spanV = Math.max(...allNodes.map(n => n.topoMm![1])) - Math.min(...allNodes.map(n => n.topoMm![1]))
      const dom: 0 | 1 = spanU >= spanV ? 0 : 1
      const ordered = [...allNodes].sort((a, b) => a.topoMm![dom] - b.topoMm![dom] || a.order - b.order)
      pushContiguousSegments(ordered)
    } else {
      pushContiguousSegments(allNodes)
    }
  }

  return { samples, idealLines, actualLines, maxExtentMm, maxAbsPct }
}

export interface IlluminationCurvePoint {
  fieldId: string
  xDeg: number
  angleDeg: number
  azimuthDeg: number
  pct: number | null
  quantity: NativeData | undefined
}

export interface IlluminationCurveSeries {
  label: string
  shiftMm: number
  signedAxis: boolean
  points: IlluminationCurvePoint[]
}

export function relativeIlluminationSeries(data: NativeData): IlluminationCurveSeries[] {
  if (!validSensorResult(data)) throw new Error('Malformed sensor scientific fields.')
  const positions: NativeData[] = data?.positions ?? []
  const fallbackIds = positions[0]?.fields?.map((f: NativeData) => String(f.field_id)) ?? []
  const { byId, singleDiameter } = sensorFieldCoordinates(data?.fields ?? data?.sensor_request?.fields, fallbackIds)

  return positions.flatMap((pos: NativeData): IlluminationCurveSeries[] => {
    const pFields: NativeData[] = pos.fields ?? []
    if (singleDiameter) {
      const points: IlluminationCurvePoint[] = pFields.map((f: NativeData, idx: number) => {
        const meta = byId.get(f.field_id) ?? { fieldId: f.field_id, angleDeg: idx, azimuthDeg: 0, signedAngleDeg: idx, diameterKey: 0 }
        const q = f.relative_illumination
        const pct = Number.isFinite(q?.value) ? Number(q.value) * 100 : null
        return { fieldId: f.field_id, xDeg: meta.signedAngleDeg, angleDeg: meta.angleDeg, azimuthDeg: meta.azimuthDeg, pct, quantity: q }
      }).sort((a, b) => a.xDeg - b.xDeg)
      return [{ label: `shift ${pos.sensor_shift_mm} mm`, shiftMm: pos.sensor_shift_mm, signedAxis: true, points }]
    }

    const azimuthGroups = new Map<number, NativeData[]>()
    const onAxisFields: NativeData[] = []
    for (const f of pFields) {
      const meta = byId.get(f.field_id)
      if (!meta || meta.angleDeg <= 1e-9) onAxisFields.push(f)
      else {
        const az = Math.round(normalizeAzimuth(meta.azimuthDeg) * 100) / 100
        const arr = azimuthGroups.get(az) ?? []
        arr.push(f)
        azimuthGroups.set(az, arr)
      }
    }
    if (azimuthGroups.size === 0) {
      return [{
        label: `shift ${pos.sensor_shift_mm} mm`,
        shiftMm: pos.sensor_shift_mm,
        signedAxis: false,
        points: onAxisFields.map(f => ({
          fieldId: f.field_id,
          xDeg: 0,
          angleDeg: 0,
          azimuthDeg: 0,
          pct: Number.isFinite(f.relative_illumination?.value) ? Number(f.relative_illumination.value) * 100 : null,
          quantity: f.relative_illumination,
        })),
      }]
    }
    return [...azimuthGroups.entries()].sort((a, b) => a[0] - b[0]).map(([az, group]) => {
      const points: IlluminationCurvePoint[] = [...onAxisFields, ...group].map(f => {
        const meta = byId.get(f.field_id) ?? { fieldId: f.field_id, angleDeg: 0, azimuthDeg: az, signedAngleDeg: 0, diameterKey: az }
        const q = f.relative_illumination
        const pct = Number.isFinite(q?.value) ? Number(q.value) * 100 : null
        return { fieldId: f.field_id, xDeg: meta.angleDeg, angleDeg: meta.angleDeg, azimuthDeg: az, pct, quantity: q }
      }).sort((a, b) => a.xDeg - b.xDeg)
      return { label: `shift ${pos.sensor_shift_mm} mm · az ${az}°`, shiftMm: pos.sensor_shift_mm, signedAxis: false, points }
    })
  })
}

export interface ChromaticLateralPoint {
  fieldId: string
  xDeg: number
  angleDeg: number
  azimuthDeg: number
  radialShiftUm: number | null
  magnitudeUm: number | null
  hitMm: [number, number] | null
  deltaUvMm: [number, number] | null
  status: string
  reason: string | null
}

export interface ChromaticLateralCurve {
  key: string
  label: string
  wavelengthNm: number
  azimuthDeg: number | null
  azimuthIndex: number
  isReference: boolean
  points: ChromaticLateralPoint[]
}

export interface ChromaticPlotSeries {
  referenceWavelengthNm: number
  longitudinalStatus: string
  longitudinalBasis: string | null
  longitudinalReason: string | null
  coaxialTolerance: { lateral_mm: number; tilt_rad: number } | null
  axialSpanUm: number | null
  longitudinalPoints: {
    wavelengthNm: number
    shiftUm: number | null
    bflMm: number | null
    eflMm: number | null
    sensorEflMm: number | null
    status: string
    reason: string | null
  }[]
  lateralStatus: string
  lateralReason: string | null
  maxLateralUm: number | null
  signedFieldAxis: boolean
  lateralCurves: ChromaticLateralCurve[]
  lateralRows: (ChromaticLateralPoint & { wavelengthNm: number })[]
}

export function chromaticSeries(data: NativeData): ChromaticPlotSeries {
  if (!validChromaticResult(data)) throw new Error('Malformed chromatic aberration scientific fields.')
  const refWl = Number(data.reference_wavelength_nm)
  const longitudinalPoints = (data.longitudinal.samples ?? []).map((s: NativeData) => ({
    wavelengthNm: Number(s.wavelength_nm),
    shiftUm: Number.isFinite(s.focus_shift_mm) ? Number(s.focus_shift_mm) * 1000 : null,
    bflMm: Number.isFinite(s.bfl_mm) ? Number(s.bfl_mm) : null,
    eflMm: Number.isFinite(s.efl_mm) ? Number(s.efl_mm) : null,
    sensorEflMm: Number.isFinite(s.sensor_efl_mm) ? Number(s.sensor_efl_mm) : null,
    status: String(s.status ?? 'UNKNOWN'),
    reason: typeof s.reason === 'string' ? s.reason : null,
  })).sort((a: { wavelengthNm: number }, b: { wavelengthNm: number }) => a.wavelengthNm - b.wavelengthNm)

  const rawTol = data.longitudinal.coaxial_tolerance
  const coaxialTolerance = rawTol && typeof rawTol === 'object' && Number.isFinite(rawTol.lateral_mm) && Number.isFinite(rawTol.tilt_rad)
    ? { lateral_mm: Number(rawTol.lateral_mm), tilt_rad: Number(rawTol.tilt_rad) }
    : null

  const latFields: NativeData[] = data.lateral.fields ?? []
  const { byId, singleDiameter } = sensorFieldCoordinates(latFields)
  const wls: number[] = [...data.wavelengths_nm].map(Number).sort((a, b) => a - b)

  const buildPoint = (f: NativeData, wl: number, xDeg: number, azimuthOverride?: number): ChromaticLateralPoint => {
    const meta = byId.get(f.field_id) ?? {
      fieldId: String(f.field_id),
      angleDeg: Number(f.angle_deg) || 0,
      azimuthDeg: Number(f.azimuth_deg) || 0,
      signedAngleDeg: Number(f.angle_deg) || 0,
      diameterKey: 0,
    }
    const sample = (f.samples ?? []).find((s: NativeData) => Math.abs(Number(s.wavelength_nm) - wl) <= 1e-6)
    return {
      fieldId: String(f.field_id),
      xDeg,
      angleDeg: meta.angleDeg,
      azimuthDeg: azimuthOverride ?? meta.azimuthDeg,
      radialShiftUm: Number.isFinite(sample?.radial_shift_mm) ? Number(sample.radial_shift_mm) * 1000 : null,
      magnitudeUm: Number.isFinite(sample?.lateral_magnitude_mm) ? Number(sample.lateral_magnitude_mm) * 1000 : null,
      hitMm: vector(sample?.hit_mm, 2) ? ([sample.hit_mm[0], sample.hit_mm[1]] as [number, number]) : null,
      deltaUvMm: vector(sample?.delta_uv_mm, 2) ? ([sample.delta_uv_mm[0], sample.delta_uv_mm[1]] as [number, number]) : null,
      status: String(sample?.status ?? 'UNAVAILABLE'),
      reason: typeof sample?.reason === 'string' ? sample.reason : null,
    }
  }

  let lateralCurves: ChromaticLateralCurve[]
  if (singleDiameter) {
    lateralCurves = wls.map(wl => {
      const isReference = Math.abs(wl - refWl) <= 1e-6
      const points = latFields.map((f: NativeData) => {
        const meta = byId.get(f.field_id)
        return buildPoint(f, wl, meta ? meta.signedAngleDeg : (Number(f.angle_deg) || 0))
      }).sort((a, b) => a.xDeg - b.xDeg)
      return {
        key: `${wl}`,
        label: `${wl} nm${isReference ? ' (ref)' : ''}`,
        wavelengthNm: wl,
        azimuthDeg: null,
        azimuthIndex: 0,
        isReference,
        points,
      }
    })
  } else {
    const azimuthGroups = new Map<number, NativeData[]>()
    const onAxisFields: NativeData[] = []
    for (const f of latFields) {
      const meta = byId.get(f.field_id)
      if (!meta || meta.angleDeg <= 1e-9) {
        onAxisFields.push(f)
      } else {
        const az = Math.round(normalizeAzimuth(meta.azimuthDeg) * 100) / 100
        const arr = azimuthGroups.get(az) ?? []
        arr.push(f)
        azimuthGroups.set(az, arr)
      }
    }
    const sortedAzimuths = [...azimuthGroups.entries()].sort((a, b) => a[0] - b[0])
    lateralCurves = wls.flatMap(wl => {
      const isReference = Math.abs(wl - refWl) <= 1e-6
      if (sortedAzimuths.length === 0) {
        return [{
          key: `${wl}`,
          label: `${wl} nm${isReference ? ' (ref)' : ''}`,
          wavelengthNm: wl,
          azimuthDeg: null,
          azimuthIndex: 0,
          isReference,
          points: onAxisFields.map(f => buildPoint(f, wl, 0)),
        }]
      }
      return sortedAzimuths.map(([az, group], azIndex): ChromaticLateralCurve => {
        const combined = [...onAxisFields, ...group]
        const points = combined.map(f => {
          const meta = byId.get(f.field_id)
          const ang = meta ? meta.angleDeg : (Number(f.angle_deg) || 0)
          return buildPoint(f, wl, ang, ang <= 1e-9 ? (meta?.azimuthDeg ?? 0) : az)
        }).sort((a, b) => a.xDeg - b.xDeg)
        return {
          key: `${wl}@az${az}`,
          label: `${wl} nm · az ${az}°${isReference ? ' (ref)' : ''}`,
          wavelengthNm: wl,
          azimuthDeg: az,
          azimuthIndex: azIndex,
          isReference,
          points,
        }
      })
    })
  }

  const lateralRows = latFields.flatMap((f: NativeData) => {
    const meta = byId.get(f.field_id)
    const xDeg = singleDiameter ? (meta ? meta.signedAngleDeg : (Number(f.angle_deg) || 0)) : (meta ? meta.angleDeg : (Number(f.angle_deg) || 0))
    return wls.map(wl => ({ ...buildPoint(f, wl, xDeg), wavelengthNm: wl }))
  })

  return {
    referenceWavelengthNm: refWl,
    longitudinalStatus: String(data.longitudinal.status),
    longitudinalBasis: typeof data.longitudinal.basis === 'string' ? data.longitudinal.basis : null,
    longitudinalReason: typeof data.longitudinal.reason === 'string' ? data.longitudinal.reason : null,
    coaxialTolerance,
    axialSpanUm: Number.isFinite(data.longitudinal.axial_span_mm) ? Number(data.longitudinal.axial_span_mm) * 1000 : null,
    longitudinalPoints,
    lateralStatus: String(data.lateral.status),
    lateralReason: typeof data.lateral.reason === 'string' ? data.lateral.reason : null,
    maxLateralUm: Number.isFinite(data.lateral.max_displacement_mm) ? Number(data.lateral.max_displacement_mm) * 1000 : null,
    signedFieldAxis: singleDiameter,
    lateralCurves,
    lateralRows,
  }
}
