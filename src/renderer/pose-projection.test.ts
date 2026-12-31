import { expect, it } from 'vitest'
import { projectPoses } from './pose-projection'
const doc = (components: unknown[]) => ({ schema: 'opensci.project', project_schema_version: '2.0', components })
it('projects arbitrary native JSON without unsafe React display values', () => {
  for (const value of [null, 0, [], {}, 'unknown']) expect(projectPoses(value)).toEqual([])
  const rows = projectPoses(doc([null, [], 4, { instance_id: {}, product: { optical_sku: {} }, nominal_pose: null }, { instance_id: 'x', optical_role: { nested: true }, nominal_pose: { position_mm: [null, {}, []] } }]))
  expect(rows).toHaveLength(5)
  expect(rows.every(row => !row.editable && typeof row.id === 'string' && typeof row.description === 'string')).toBe(true)
})
it('allows only unique finite bounded numeric triples and preserves read-only rows', () => {
  const component = (id: string, position: unknown) => ({ instance_id: id, nominal_pose: { position_mm: position } })
  const rows = projectPoses(doc([component('ok', [1, 2, 3]), component('dup', [1, 2, 3]), null, component('dup', [4, 5, 6]), component('strings', ['1', 2, 3]), component('large', [1e10, 0, 0]), component('short', [0, 0])]))
  expect(rows.map(r => r.editable)).toEqual([true, false, false, false, false, false, false])
  expect(rows[0].values).toEqual(['1', '2', '3'])
})
