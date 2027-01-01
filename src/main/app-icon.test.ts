import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(__dirname, '../..')
const iconRelativePath = 'docs/images/rimeoptics-icon.png'

describe('application icon configuration', () => {
  it('ships a high-resolution PNG icon wired to Electron window, Windows build, and README', async () => {
    const [iconBytes, pkgRaw, mainSource, rendererSource, readme] = await Promise.all([
      readFile(resolve(root, iconRelativePath)),
      readFile(resolve(root, 'package.json'), 'utf8'),
      readFile(resolve(root, 'src/main/index.ts'), 'utf8'),
      readFile(resolve(root, 'src/renderer/src.tsx'), 'utf8'),
      readFile(resolve(root, 'README.md'), 'utf8'),
    ])

    expect(iconBytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    const width = iconBytes.readUInt32BE(16)
    const height = iconBytes.readUInt32BE(20)
    expect(width).toBeGreaterThanOrEqual(256)
    expect(height).toBeGreaterThanOrEqual(256)

    const pkg = JSON.parse(pkgRaw)
    expect(pkg.build.icon).toBe(iconRelativePath)
    expect(pkg.build.files).toContain(iconRelativePath)
    expect(pkg.build.win.icon).toBe(iconRelativePath)
    expect(pkg.build.win.signExecutable).toBe(false)
    expect(pkg.build.win.signAndEditExecutable).toBeUndefined()

    expect(mainSource).toContain('../../docs/images/rimeoptics-icon.png')
    expect(mainSource).toContain('nativeImage.createFromPath')
    expect(rendererSource).toContain('../../docs/images/rimeoptics-icon.png')
    expect(readme).toContain(iconRelativePath)
  })
})
