import { describe, expect, it } from 'vitest'
import { assertOnlyPoseChanged, poseOperation, validateEdit } from './native-edit'
import { cliArgs, runArgs } from './engine'
const before = '{"components":[{"instance_id":"L1","nominal_pose":{"position_mm":[0,0,0]},"future":{"v":1.230000000000000001}}],"resources":{"keep":true}}'
const edit = { instanceId: 'L1', position: [10, 0, 0] as [number, number, number] }
describe('native edits', () => {
  it('only emits absolute native pose ops', () => expect(poseOperation(validateEdit(edit))).toEqual({ op: 'set_component_pose', instance_id: 'L1', position_mm: [10, 0, 0] }))
  it('rejects arbitrary paths, surplus keys and nonfinite numbers', () => {
    for (const value of [{ ...edit, path: 'C:/x' }, { ...edit, position: [NaN, 0, 0] }, { ...edit, position: ['1', 0, 0] }, null]) expect(() => validateEdit(value)).toThrow()
  })
  it('preserves unknown fields and precise decimal tokens while allowing formatting', () => {
    expect(() => assertOnlyPoseChanged(before, before.replace('[0,0,0]', '[10.0,0.0,0.0]'), edit)).not.toThrow()
    expect(() => assertOnlyPoseChanged(before, before.replace('[0,0,0]', '[10,0,0]').replace('1.230000000000000001', '1.23'), edit)).toThrow('unrelated')
    expect(() => assertOnlyPoseChanged(before, before.replace('[0,0,0]', '[10,0,0]').replace('"keep":true', '"keep":false'), edit)).toThrow()
  })
  it('uses argv without shell interpolation and explicit status contract', () => {
    expect(cliArgs(runArgs('C:/中文 & x/input.json', 'C:/out', 'C:/resources'))).toEqual(['-I', '-m', 'os_optics.cli', 'project', 'run', 'C:/中文 & x/input.json', '--out-dir', 'C:/out', '--pattern-dir', 'C:/resources', '--progress', 'json', '--status-contract', 'requirements'])
  })
})
