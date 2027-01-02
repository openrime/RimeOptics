import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildDefaultToleranceConfig,
  compileKitToleranceSpec,
  computeHistogramBins,
  computeQuantiles,
  renderSensitivityTornadoSvg,
  renderToleranceHistogramSvg,
  resolvePhysicalGroupsPartition,
  validateToleranceConfig,
  type PhysicalToleranceGroup,
  type ToleranceNormalizedReport,
} from './tolerance'

const sensorImagingDoc = JSON.parse(
  readFileSync(join(process.cwd(), 'resources/examples/sensor-imaging.json'), 'utf8'),
)

describe('Tolerance & sensitivity specification builder, validator, and statistical charts', () => {
  it('auto-generates sensor-mtf budget for imaging prescriptions and kit-targets budget when targets exist', () => {
    const stdCfg = buildDefaultToleranceConfig(sensorImagingDoc, 'standard')
    const precCfg = buildDefaultToleranceConfig(sensorImagingDoc, 'precision')
    expect(stdCfg.mode).toBe('sensor-mtf')
    expect(stdCfg.parameters.length).toBeGreaterThanOrEqual(8)
    expect(() => validateToleranceConfig(stdCfg)).not.toThrow()
    expect(() => validateToleranceConfig(precCfg)).not.toThrow()
    // Precision budget has strictly tighter bounds than standard budget
    expect(precCfg.parameters[0]!.bound).toBeLessThan(stdCfg.parameters[0]!.bound)

    const withTargets = {
      ...sensorImagingDoc,
      targets: [{ target_id: 'spot_rms', maximum: 0.02, unit: 'mm' }],
    }
    const kitCfg = buildDefaultToleranceConfig(withTargets, 'alignment')
    expect(kitCfg.mode).toBe('kit-targets')
    expect(kitCfg.targetId).toBe('spot_rms')

    const kitTolSpec = compileKitToleranceSpec(kitCfg, 'tolerance', withTargets) as any
    expect(kitTolSpec.seed).toBe(20260601)
    expect(kitTolSpec.samples).toBe(24)
    expect(JSON.stringify(kitTolSpec.parameters)).toContain('"$value"')
    expect(kitTolSpec.compensation?.enabled).toBe(true)

    const kitSensSpec = compileKitToleranceSpec(kitCfg, 'sensitivity', withTargets) as any
    expect(kitSensSpec.value_use).toBe('reported')
    expect(kitSensSpec.parameters[0].steps).toHaveLength(2)
  })

  it('rejects malformed keys, invalid parameter identifiers, or zero enabled parameters', () => {
    const base = buildDefaultToleranceConfig(sensorImagingDoc, 'standard')
    expect(() => validateToleranceConfig({ ...base, extraEvilPath: 'C:/secret' })).toThrow('Unknown')
    expect(() => validateToleranceConfig({ ...base, samples: 10000 })).toThrow('Sample count')
    expect(() =>
      validateToleranceConfig({
        ...base,
        parameters: base.parameters.map(p => ({ ...p, enabled: false })),
      }),
    ).toThrow('Enable at least one')
    expect(() =>
      validateToleranceConfig({
        ...base,
        parameters: [{ ...base.parameters[0]!, name: '../bad' }],
      }),
    ).toThrow('Invalid parameter identifier')

    // Surface parameters MUST carry modelId, surfaceIndex, and finite non-zero nominalValue
    const surfParam = base.parameters.find(p => p.kind === 'surface_radius')!
    expect(() =>
      validateToleranceConfig({
        ...base,
        parameters: [{ ...surfParam, modelId: undefined }],
      }),
    ).toThrow('requires a valid modelId')
    expect(() =>
      validateToleranceConfig({
        ...base,
        parameters: [{ ...surfParam, surfaceIndex: undefined }],
      }),
    ).toThrow('requires a valid surfaceIndex')
    expect(() =>
      validateToleranceConfig({
        ...base,
        parameters: [{ ...surfParam, nominalValue: undefined }],
      }),
    ).toThrow('requires a finite nominalValue')

    // Component pose parameters MUST carry instanceId
    const compParam = base.parameters.find(p => p.kind === 'component_axial')!
    expect(() =>
      validateToleranceConfig({
        ...base,
        parameters: [{ ...compParam, instanceId: undefined }],
      }),
    ).toThrow('requires a valid instanceId')
  })

  it('preserves <= 64-char unique parameter identifiers even when long component/surface IDs collide at prefix 64', () => {
    const sharedPrefix = 'VERY_LONG_OPTICAL_SUBASSEMBLY_COMPONENT_IDENTIFIER_PREFIX_1234567890'
    const longDoc = structuredClone(sensorImagingDoc)
    longDoc.components[1].instance_id = `${sharedPrefix}_GROUP_A`
    longDoc.components[2].instance_id = `${sharedPrefix}_GROUP_B`
    const cfg = buildDefaultToleranceConfig(longDoc, 'standard')
    expect(cfg.parameters.length).toBeGreaterThan(6)
    const names = new Set<string>()
    for (const p of cfg.parameters) {
      expect(p.name.length).toBeLessThanOrEqual(64)
      expect(names.has(p.name)).toBe(false)
      names.add(p.name)
    }
    expect(() => validateToleranceConfig(cfg)).not.toThrow()
  })

  it('computes quantiles, preserves complete denominators (including 0/N yield & error trials), and exports histogram/tornado SVGs', () => {
    const vals = [0.22, 0.25, 0.28, 0.31, 0.34, 0.36]
    const q = computeQuantiles(vals)
    expect(q.min).toBeCloseTo(0.22, 6)
    expect(q.max).toBeCloseTo(0.36, 6)
    expect(q.p50).toBeCloseTo(0.295, 6)

    // Zero-yield 0/8 cliff with 2 out-of-model trials (plotted 6 of 8 values)
    const bounds = { minimum: 0.6, maximum: 1.0 }
    const bins = computeHistogramBins(vals, bounds, 0.58, 10)
    expect(bins.bins.reduce((s, b) => s + b.count, 0)).toBe(6)
    expect(bins.bins.reduce((s, b) => s + b.passCount, 0)).toBe(0)
    expect(bins.bins.reduce((s, b) => s + b.failCount, 0)).toBe(6)

    const cfg = buildDefaultToleranceConfig(sensorImagingDoc, 'precision')
    const tolReport: ToleranceNormalizedReport = {
      taskId: '11111111-2222-4333-8444-555555555555',
      kind: 'tolerance',
      mode: 'sensor-mtf',
      tier: 'precision',
      inputSha256: 'b'.repeat(64),
      execution: 'completed',
      exitCode: 1,
      error: null,
      metricId: 'mtf_40',
      metricLabel: 'Worst-field MTF @ 40 lp/mm',
      unit: 'MTF',
      seed: 20260601,
      requestedSamples: 8,
      evaluatedSamples: 6,
      bounds,
      nominalValue: 0.58,
      counts: { pass: 0, fail: 6, error: 0, outOfModel: 2, other: 0 },
      passFraction: 0,
      asBuilt: {
        values: vals,
        sampleIndices: [1, 2, 3, 4, 5, 6],
        quantiles: q,
        passCount: 0,
        passFraction: 0,
      },
      compensated: {
        values: vals.map(v => v + 0.32),
        sampleIndices: [1, 2, 3, 4, 5, 6],
        shiftsMm: [0.05, 0.05, -0.05, 0.1, 0.0, -0.1],
        quantiles: computeQuantiles(vals.map(v => v + 0.32)),
        passCount: 3,
        passFraction: 3 / 8,
      },
      config: cfg,
      rawSummary: {},
    }

    const asBuiltSvg = renderToleranceHistogramSvg(tolReport, { theme: 'light', showCompensated: false })
    expect(asBuiltSvg).toContain('plotted 6 of 8 values')
    expect(asBuiltSvg).toContain('0/8')
    expect(asBuiltSvg).toContain('>2</text>') // Out/Err count = 2

    const compSvg = renderToleranceHistogramSvg(tolReport, { theme: 'dark', showCompensated: true })
    expect(compSvg).toContain('3/8')
    expect(compSvg).toContain('As-Built yield 0/8')

    const sensReport: ToleranceNormalizedReport = {
      ...tolReport,
      kind: 'sensitivity',
      sensitivityRows: [
        {
          parameter: 'dz_POLYMER',
          label: 'POLYMER Axial Δz',
          rank: 1,
          derivative: -0.02,
          secondDifference: -8.4,
          scale: 0.05,
          linearTerm: 0.001,
          quadraticTerm: 0.0105,
          taylorChangeAtScale: 0.0115,
          unit: 'MTF/mm',
          method: 'central',
          flags: ['NEAR_EXTREMUM'],
        },
      ],
    }
    const tornadoSvg = renderSensitivityTornadoSvg(sensReport, { theme: 'light' })
    expect(tornadoSvg).toContain('Sensitivity Tornado')
    expect(tornadoSvg).toContain('NEAR_EXTREMUM')
    expect(tornadoSvg).toContain('POLYMER Axial')
  })

  it('rejects duplicate parameter references across or within physical group channels and enforces exact active-parameter partition', () => {
    const base = buildDefaultToleranceConfig(sensorImagingDoc, 'standard')
    const enabled = base.parameters.filter(p => p.enabled)
    const pA = enabled[0]!
    const pB = enabled[1]!

    // 1) Duplicate across channels of the same radial group: { x: [dx], y: [dx] }
    const dupAcrossChannels: PhysicalToleranceGroup = {
      id: 'bad_rad_dup',
      kind: 'radial',
      limit: 0.05,
      distribution: { kind: 'normal', truncateSigma: 3 },
      channels: { x: [pA.name], y: [pA.name] },
    }
    expect(() =>
      validateToleranceConfig({
        ...base,
        usePhysicalGroups: true,
        physicalGroups: [dupAcrossChannels],
      }),
    ).toThrow(/multiple times/i)

    // 2) Duplicate within the same channel array: { value: [dx, dx] }
    const dupWithinChannel: PhysicalToleranceGroup = {
      id: 'bad_shared_dup',
      kind: 'shared',
      limit: 0.05,
      distribution: { kind: 'uniform' },
      channels: { value: [pA.name, pA.name] },
    }
    expect(() =>
      validateToleranceConfig({
        ...base,
        usePhysicalGroups: true,
        physicalGroups: [dupWithinChannel],
      }),
    ).toThrow(/multiple times/i)

    // 3) Duplicate across two distinct explicit groups
    expect(() =>
      validateToleranceConfig({
        ...base,
        usePhysicalGroups: true,
        physicalGroups: [
          { id: 'grp_one', kind: 'shared', limit: 0.05, distribution: { kind: 'uniform' }, channels: { value: [pA.name] } },
          { id: 'grp_two', kind: 'shared', limit: 0.05, distribution: { kind: 'uniform' }, channels: { value: [pA.name] } },
        ],
      }),
    ).toThrow(/assigned to multiple physical groups/i)

    // 4) Direct resolvePhysicalGroupsPartition also refuses intra-group cross-channel duplicates
    expect(() => resolvePhysicalGroupsPartition([pA, pB], [dupAcrossChannels])).toThrow(/more than once/i)

    // 5) Valid explicit radial group + remaining active params partitions every active parameter exactly once
    const validRadial: PhysicalToleranceGroup = {
      id: 'ok_rad',
      kind: 'radial',
      limit: 0.05,
      distribution: { kind: 'normal', truncateSigma: 3 },
      channels: { x: [pA.name], y: [pB.name] },
    }
    expect(() =>
      validateToleranceConfig({
        ...base,
        usePhysicalGroups: true,
        physicalGroups: [validRadial],
      }),
    ).not.toThrow()
    const resolved = resolvePhysicalGroupsPartition(enabled, [validRadial])
    const counts = new Map<string, number>()
    for (const g of resolved) {
      for (const arr of Object.values(g.channels)) {
        for (const n of arr) counts.set(n, (counts.get(n) ?? 0) + 1)
      }
    }
    expect(counts.size).toBe(enabled.length)
    for (const p of enabled) {
      expect(counts.get(p.name)).toBe(1)
    }
  })
})
