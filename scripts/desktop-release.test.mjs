import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { releaseConfiguration, releaseManifest } from './desktop-release.mjs'

test('releaseConfiguration embeds build version and advisory metadata without signing keys', () => {
  const config = releaseConfiguration({
    baseVersion: '0.1.0',
    releaseId: '20270101-56ce47',
    builtAt: 1798768893,
    baseBuildConfig: { appId: 'org.rimeoptics.desktop', asar: true },
    endpoint: 'https://example.test/latest.json',
    releaseBaseUrl: 'https://example.test/releases/tag',
    downloadBaseUrl: 'https://example.test/releases/download',
  })
  assert.equal(config.appId, 'org.rimeoptics.desktop')
  assert.equal(config.extraMetadata.version, '0.1.0-20270101-56ce47')
  assert.deepEqual(config.extraMetadata.rimeopticsReleaseAdvisory, {
    builtAt: 1798768893,
    endpoint: 'https://example.test/latest.json',
    releaseBaseUrl: 'https://example.test/releases/tag',
    downloadBaseUrl: 'https://example.test/releases/download',
  })
})

test('releaseConfiguration enforces distributor URL security and blocks HTTPS-to-HTTP downgrades', () => {
  const base = {
    baseVersion: '0.1.0',
    releaseId: '20270101-56ce47',
    builtAt: 1000,
    endpoint: 'https://example.test/latest.json',
    releaseBaseUrl: 'https://example.test/releases/tag',
  }
  assert.throws(() => releaseConfiguration({ ...base, endpoint: undefined }))
  assert.throws(() => releaseConfiguration({ ...base, releaseBaseUrl: '' }))
  assert.throws(() => releaseConfiguration({ ...base, downloadBaseUrl: 'file:///tmp' }))
  assert.throws(() =>
    releaseConfiguration({
      ...base,
      endpoint: 'http://example.test/latest.json',
      releaseBaseUrl: 'http://example.test/releases',
      downloadBaseUrl: 'http://example.test/releases/download',
    }),
  )
  assert.throws(() =>
    releaseConfiguration({
      ...base,
      endpoint: 'https://example.test/latest.json',
      downloadBaseUrl: 'http://example.test/releases/download',
      allowHttp: true,
    }),
  )
  const explicitHttp = releaseConfiguration({
    ...base,
    endpoint: 'http://example.test/latest.json',
    releaseBaseUrl: 'http://example.test/releases',
    downloadBaseUrl: 'http://example.test/releases/download',
    allowHttp: true,
  })
  assert.deepEqual(explicitHttp.extraMetadata.rimeopticsReleaseAdvisory, {
    builtAt: 1000,
    endpoint: 'http://example.test/latest.json',
    releaseBaseUrl: 'http://example.test/releases',
    downloadBaseUrl: 'http://example.test/releases/download',
    allowHttp: true,
  })
})

test('releaseManifest records NSIS setup and portable checksums while ignoring build sidecars', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'rimeoptics-release-manifest-'))
  const version = '0.1.0-20270101-56ce47'
  const tag = 'release-20270101-56ce47'
  try {
    await mkdir(path.join(directory, 'win-unpacked'), { recursive: true })
    await mkdir(path.join(directory, '.icon-ico'), { recursive: true })
    await writeFile(path.join(directory, 'win-unpacked', 'RimeOptics.exe'), 'unpacked-binary')
    await writeFile(path.join(directory, '.icon-ico', 'icon.ico'), 'converted-icon')
    await writeFile(path.join(directory, 'builder-effective-config.yaml'), 'appId: test\n')
    await writeFile(path.join(directory, `RimeOptics-${version}-win-x64-setup.exe`), 'setup-bytes')
    await writeFile(path.join(directory, `RimeOptics-${version}-win-x64-setup.exe.blockmap`), 'bm')
    await writeFile(path.join(directory, `RimeOptics-${version}-win-x64-setup.exe.sha256`), 'sha')
    await writeFile(path.join(directory, `RimeOptics-${version}-win-x64-portable.exe`), 'portable-bytes')

    const manifest = await releaseManifest({
      directory,
      version,
      builtAt: 1798768893,
      tag,
    })
    assert.deepEqual(manifest.platforms, ['windows-x86_64'])
    assert.equal(manifest.tag, tag)
    assert.deepEqual(manifest.installers['windows-x86_64'], {
      file: `RimeOptics-${version}-win-x64-setup.exe`,
      size: Buffer.byteLength('setup-bytes'),
      sha256: createHash('sha256').update('setup-bytes').digest('hex'),
    })
    assert.deepEqual(manifest.installers['windows-x86_64-portable'], {
      file: `RimeOptics-${version}-win-x64-portable.exe`,
      size: Buffer.byteLength('portable-bytes'),
      sha256: createHash('sha256').update('portable-bytes').digest('hex'),
    })

    await writeFile(path.join(directory, 'unexpected-arm64.exe'), 'bad')
    await assert.rejects(() => releaseManifest({ directory, version, builtAt: 1798768893, tag }), /unexpected/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('releaseManifest rejects empty artifact directories and mismatched tag suffixes', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'rimeoptics-release-empty-'))
  try {
    await assert.rejects(
      () =>
        releaseManifest({
          directory,
          version: '0.1.0-20270101-56ce47',
          builtAt: 1000,
          tag: 'release-20270101-56ce47',
        }),
      /no release installers found/,
    )
    await assert.rejects(
      () =>
        releaseManifest({
          directory,
          version: '0.1.0-20270101-56ce47',
          builtAt: 1000,
          tag: 'release-20270101-aaaaaa',
        }),
      /invalid release manifest identity/,
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
