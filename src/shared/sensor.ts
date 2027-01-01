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
  const samples: GridDistortionSample[] = []
  for (const f of pos?.fields ?? []) {
    const q = f.distortion?.measured_focal_length
    const chief = vector(f.chief_ray?.value, 2) ? ([f.chief_ray.value[0], f.chief_ray.value[1]] as [number, number]) : null
    if (vector(q?.ideal_mm, 2) && vector(q?.displacement_mm, 2)) {
      const idealMm: [number, number] = [q.ideal_mm[0], q.ideal_mm[1]]
      const actualMm: [number, number] = [q.displacement_mm[0], q.displacement_mm[1]]
      samples.push({
        fieldId: f.field_id,
        idealMm,
        actualMm,
        deltaMm: [actualMm[0] - idealMm[0], actualMm[1] - idealMm[1]],
        pct: Number.isFinite(q?.value) ? Number(q.value) * 100 : null,
        onAxis: false,
        chiefHitMm: chief,
      })
    } else if (q?.reason === 'ON_AXIS') {
      samples.push({
        fieldId: f.field_id,
        idealMm: [0, 0],
        actualMm: [0, 0],
        deltaMm: [0, 0],
        pct: null,
        onAxis: true,
        chiefHitMm: chief,
      })
    }
  }

  const maxExtentMm = Math.max(
    1e-3,
    ...samples.flatMap(s => [Math.abs(s.idealMm[0]), Math.abs(s.idealMm[1]), Math.abs(s.actualMm[0]), Math.abs(s.actualMm[1])]),
  )
  const validPcts = samples.map(s => s.pct).filter((v): v is number => v !== null && Number.isFinite(v))
  const maxAbsPct = validPcts.length ? Math.max(...validPcts.map(Math.abs)) : null

  // Group into 2D grid rows (shared ideal v) and columns (shared ideal u) when a genuine 2D grid is sampled.
  const tol = Math.max(1e-4, maxExtentMm * 0.015)
  const clusterAxis = (axis: 0 | 1) => {
    const groups: GridDistortionSample[][] = []
    const sorted = [...samples].sort((a, b) => a.idealMm[axis] - b.idealMm[axis])
    for (const s of sorted) {
      const last = groups[groups.length - 1]
      if (!last || Math.abs(s.idealMm[axis] - last[0].idealMm[axis]) > tol) groups.push([s])
      else last.push(s)
    }
    return groups
  }
  const cols = clusterAxis(0)
  const rows = clusterAxis(1)
  const idealLines: [number, number][][] = []
  const actualLines: [number, number][][] = []
  if (cols.length >= 2 && rows.length >= 2) {
    for (const col of cols) {
      if (col.length >= 2) {
        const ordered = [...col].sort((a, b) => a.idealMm[1] - b.idealMm[1])
        idealLines.push(ordered.map(s => s.idealMm))
        actualLines.push(ordered.map(s => s.actualMm))
      }
    }
    for (const row of rows) {
      if (row.length >= 2) {
        const ordered = [...row].sort((a, b) => a.idealMm[0] - b.idealMm[0])
        idealLines.push(ordered.map(s => s.idealMm))
        actualLines.push(ordered.map(s => s.actualMm))
      }
    }
  } else if (samples.length >= 2) {
    // 1D slice: sort along dominant axis and connect evaluated samples without fabricating orthogonal points.
    const spanU = Math.max(...samples.map(s => s.idealMm[0])) - Math.min(...samples.map(s => s.idealMm[0]))
    const spanV = Math.max(...samples.map(s => s.idealMm[1])) - Math.min(...samples.map(s => s.idealMm[1]))
    const dom: 0 | 1 = spanU >= spanV ? 0 : 1
    const ordered = [...samples].sort((a, b) => a.idealMm[dom] - b.idealMm[dom])
    idealLines.push(ordered.map(s => s.idealMm))
    actualLines.push(ordered.map(s => s.actualMm))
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

export interface ChromaticPlotSeries {
  referenceWavelengthNm: number
  longitudinalStatus: string
  longitudinalReason: string | null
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
  lateralCurves: {
    wavelengthNm: number
    isReference: boolean
    points: {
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
    }[]
  }[]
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

  const latFields: NativeData[] = data.lateral.fields ?? []
  const { byId, singleDiameter } = sensorFieldCoordinates(latFields)
  const wls: number[] = [...data.wavelengths_nm].map(Number).sort((a, b) => a - b)

  const lateralCurves = wls.map(wl => {
    const isReference = Math.abs(wl - refWl) <= 1e-6
    const points = latFields.map((f: NativeData) => {
      const meta = byId.get(f.field_id) ?? { fieldId: f.field_id, angleDeg: Number(f.angle_deg) || 0, azimuthDeg: Number(f.azimuth_deg) || 0, signedAngleDeg: Number(f.angle_deg) || 0, diameterKey: 0 }
      const sample = (f.samples ?? []).find((s: NativeData) => Math.abs(Number(s.wavelength_nm) - wl) <= 1e-6)
      return {
        fieldId: String(f.field_id),
        xDeg: singleDiameter ? meta.signedAngleDeg : meta.angleDeg,
        angleDeg: meta.angleDeg,
        azimuthDeg: meta.azimuthDeg,
        radialShiftUm: Number.isFinite(sample?.radial_shift_mm) ? Number(sample.radial_shift_mm) * 1000 : null,
        magnitudeUm: Number.isFinite(sample?.lateral_magnitude_mm) ? Number(sample.lateral_magnitude_mm) * 1000 : null,
        hitMm: vector(sample?.hit_mm, 2) ? ([sample.hit_mm[0], sample.hit_mm[1]] as [number, number]) : null,
        deltaUvMm: vector(sample?.delta_uv_mm, 2) ? ([sample.delta_uv_mm[0], sample.delta_uv_mm[1]] as [number, number]) : null,
        status: String(sample?.status ?? 'UNAVAILABLE'),
        reason: typeof sample?.reason === 'string' ? sample.reason : null,
      }
    }).sort((a, b) => a.xDeg - b.xDeg || a.azimuthDeg - b.azimuthDeg)
    return { wavelengthNm: wl, isReference, points }
  })

  return {
    referenceWavelengthNm: refWl,
    longitudinalStatus: String(data.longitudinal.status),
    longitudinalReason: typeof data.longitudinal.reason === 'string' ? data.longitudinal.reason : null,
    axialSpanUm: Number.isFinite(data.longitudinal.axial_span_mm) ? Number(data.longitudinal.axial_span_mm) * 1000 : null,
    longitudinalPoints,
    lateralStatus: String(data.lateral.status),
    lateralReason: typeof data.lateral.reason === 'string' ? data.lateral.reason : null,
    maxLateralUm: Number.isFinite(data.lateral.max_displacement_mm) ? Number(data.lateral.max_displacement_mm) * 1000 : null,
    signedFieldAxis: singleDiameter,
    lateralCurves,
  }
}
