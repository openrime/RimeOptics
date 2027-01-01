import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer, type RequestListener, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DesktopUpdaterService,
  INSTALL_HELPER_SCRIPT,
  assertAllowedRedirect,
  createNodeFetchTransport,
  fetchReleaseManifest,
  resolveReleaseAdvisoryConfig,
  writeVerifiedInstaller,
  type StartHelperOptions,
} from './desktop-updater'
import { MAX_MANIFEST_BYTES, type ReleaseAdvisoryConfig } from '../shared/release-advisory'

const activeServers: Server[] = []
const tempDirs: string[] = []

afterEach(async () => {
  while (activeServers.length) {
    const server = activeServers.pop()!
    await new Promise<void>(r => server.close(() => r()))
  }
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

async function startHttpServer(
  handler: RequestListener,
): Promise<{ server: Server; baseUrl: string }> {
  const server = createServer(handler)
  activeServers.push(server)
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', () => resolveListen())
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected TCP address')
  return { server, baseUrl: `http://127.0.0.1:${address.port}` }
}

describe('main desktop-updater', () => {
  it('keeps embedded INSTALL_HELPER_SCRIPT byte-for-byte identical to install-update.ps1', async () => {
    const diskScript = await readFile(resolve(__dirname, 'install-update.ps1'), 'utf8')
    expect(INSTALL_HELPER_SCRIPT.replace(/\r\n/g, '\n')).toBe(diskScript.replace(/\r\n/g, '\n'))
  })

  it('resolves release advisory config strictly and selects portable vs NSIS channel', () => {
    expect(
      resolveReleaseAdvisoryConfig({
        platform: 'win32',
        arch: 'x64',
        isPackaged: false,
      }),
    ).toBeNull()

    expect(
      resolveReleaseAdvisoryConfig({
        platform: 'linux',
        arch: 'x64',
        isPackaged: true,
        rawAdvisory: { builtAt: 1200 },
      }),
    ).toBeNull()

    const nsisConfig = resolveReleaseAdvisoryConfig({
      platform: 'win32',
      arch: 'x64',
      isPackaged: true,
      rawAdvisory: { builtAt: 1200 },
    })
    expect(nsisConfig).toMatchObject({
      builtAt: 1200,
      platform: 'windows-x86_64',
      installerChannel: 'windows-x86_64',
      endpoint: 'https://github.com/openrime/RimeOptics/releases/latest/download/latest.json',
      allowHttp: false,
    })

    const portableConfig = resolveReleaseAdvisoryConfig({
      platform: 'win32',
      arch: 'x64',
      isPackaged: true,
      portableExecutableFile: 'D:\\Apps\\RimeOptics-0.1.0-win-x64-portable.exe',
      rawAdvisory: { builtAt: 1200 },
    })
    expect(portableConfig?.installerChannel).toBe('windows-x86_64-portable')

    expect(() =>
      resolveReleaseAdvisoryConfig({
        platform: 'win32',
        arch: 'x64',
        isPackaged: true,
        rawAdvisory: { builtAt: 1200, endpoint: 'http://bad.invalid/latest.json' },
      }),
    ).toThrow()
  })

  it('enforces safe redirect hops and forbids HTTPS-to-HTTP downgrades', () => {
    const httpsOrigin = new URL('https://github.com/openrime/RimeOptics/releases/latest/download/latest.json')
    const signedCdn = assertAllowedRedirect(
      'https://objects.githubusercontent.com/asset?X-Amz-Signature=123',
      httpsOrigin,
      true,
      false,
      0,
    )
    expect(signedCdn.hostname).toBe('objects.githubusercontent.com')

    // HTTPS -> HTTP downgrade is always blocked, even when allowHttp is true.
    expect(() =>
      assertAllowedRedirect('http://evil.invalid/setup.exe', httpsOrigin, true, true, 0),
    ).toThrow('Unsafe installer redirect')

    // HTTP redirect blocked when allowHttp is false.
    const httpOrigin = new URL('http://127.0.0.1:8080/latest.json')
    expect(() =>
      assertAllowedRedirect('http://127.0.0.1:8080/next.json', httpOrigin, false, false, 0),
    ).toThrow('Unsafe installer redirect')

    // Hop limit >= 10 is blocked.
    expect(() =>
      assertAllowedRedirect('https://objects.githubusercontent.com/next', httpsOrigin, true, false, 10),
    ).toThrow('Unsafe installer redirect')
  })

  it('verifies exact byte size and SHA-256 over real HTTP transfers before readiness', async () => {
    const payload = Buffer.from('verified-rimeoptics-installer-bytes')
    const validSha = createHash('sha256').update(payload).digest('hex')
    const { baseUrl } = await startHttpServer((req, res) => {
      if (req.url === '/redirect') {
        res.writeHead(302, { Location: `${baseUrl}/setup.exe?signed=1` })
        res.end()
        return
      }
      if (req.url === '/oversized.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end('x'.repeat(MAX_MANIFEST_BYTES + 128))
        return
      }
      res.writeHead(200, {
        'Content-Length': String(payload.byteLength),
        'Content-Type': 'application/octet-stream',
      })
      res.end(payload)
    })

    const transport = createNodeFetchTransport()
    await expect(
      fetchReleaseManifest(transport, `${baseUrl}/oversized.json`, true),
    ).rejects.toThrow('Release metadata is too large')

    const staging = await mkdtemp(join(tmpdir(), 'rimeoptics-transfer-test-'))
    tempDirs.push(staging)

    for (const [expectedSize, sha256, shouldSucceed] of [
      [payload.byteLength, validSha, true],
      [payload.byteLength, '0'.repeat(64), false],
      [payload.byteLength - 1, validSha, false],
      [payload.byteLength + 1, validSha, false],
    ] as const) {
      const target = join(staging, `case-${expectedSize}-${sha256.slice(0, 4)}.exe`)
      const progress: { received: number; total: number }[] = []
      const attempt = writeVerifiedInstaller({
        transport,
        url: `${baseUrl}/redirect`,
        allowHttp: true,
        destinationPath: target,
        installer: {
          file: 'setup.exe',
          size: expectedSize,
          sha256,
        },
        onProgress: p => progress.push(p),
      })
      if (shouldSucceed) {
        await attempt
        expect(await readFile(target)).toEqual(payload)
        expect(progress[0]).toEqual({ received: 0, total: payload.byteLength })
        expect(progress.at(-1)).toEqual({ received: payload.byteLength, total: payload.byteLength })
      } else {
        await expect(attempt).rejects.toThrow()
        await expect(readFile(target)).rejects.toThrow()
      }
    }
  })

  it('completes check -> download -> save -> helper handoff lifecycle and preserves readiness on failed handoff', async () => {
    const version = '0.1.0-20270102-abcdef'
    const tag = 'release-20270102-abcdef'
    const installerFile = `RimeOptics-${version}-win-x64-setup.exe`
    const installerBytes = Buffer.from('nsis-setup-binary-payload')
    const installerSha = createHash('sha256').update(installerBytes).digest('hex')

    const { baseUrl } = await startHttpServer((req, res) => {
      if (req.url === '/latest.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            version,
            tag,
            pub_date: new Date(2000 * 1000).toISOString(),
            platforms: ['windows-x86_64'],
            installers: {
              'windows-x86_64': {
                file: installerFile,
                size: installerBytes.byteLength,
                sha256: installerSha,
              },
            },
          }),
        )
        return
      }
      if (req.url === `/download/${tag}/${installerFile}`) {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
        res.end(installerBytes)
        return
      }
      res.writeHead(404)
      res.end()
    })

    const stagingParentDir = await mkdtemp(join(tmpdir(), 'rimeoptics-service-test-'))
    tempDirs.push(stagingParentDir)

    const config: ReleaseAdvisoryConfig = {
      endpoint: `${baseUrl}/latest.json`,
      releaseBaseUrl: `${baseUrl}/releases/tag`,
      downloadBaseUrl: `${baseUrl}/download`,
      builtAt: 1000,
      platform: 'windows-x86_64',
      installerChannel: 'windows-x86_64',
      allowHttp: true,
    }

    const progressUpdates: { received: number; total: number }[] = []
    const openedUrls: string[] = []
    let saveAttempts = 0
    let failSaveOnce = true
    let failHelperOnce = true
    let handoffOptions: StartHelperOptions | undefined
    let exited = false

    const updater = new DesktopUpdaterService({
      getCurrentVersion: () => '0.1.0-20270101-56ce47',
      getConfig: () => config,
      getExecutablePath: () => 'D:\\Programs\\RimeOptics\\RimeOptics.exe',
      transport: createNodeFetchTransport(),
      openExternal: async url => {
        openedUrls.push(url)
      },
      emitProgress: p => progressUpdates.push(p),
      prepareForInstall: async () => {
        saveAttempts++
        if (failSaveOnce) {
          failSaveOnce = false
          throw new Error('The file changed on disk.')
        }
      },
      startHelper: async options => {
        if (failHelperOnce) {
          failHelperOnce = false
          throw new Error('Installer helper did not acknowledge readiness')
        }
        handoffOptions = options
      },
      exitApp: () => {
        exited = true
      },
      stagingParentDir,
    })

    expect(await updater.info()).toEqual({
      currentVersion: '0.1.0-20270101-56ce47',
      supported: true,
      installMode: 'nsis',
    })
    expect(await updater.check()).toEqual({
      offer: { version, canInstall: true },
    })

    await updater.openRelease(version)
    expect(openedUrls).toEqual([`${baseUrl}/releases/tag/${tag}`])

    // Cannot install before downloading.
    await expect(updater.install(version)).rejects.toThrow('Download and verify this installer first')

    await updater.download(version)
    expect(progressUpdates.at(-1)).toEqual({
      received: installerBytes.byteLength,
      total: installerBytes.byteLength,
    })

    // Failed project save keeps prepared installer intact for retry.
    await expect(updater.install(version)).rejects.toThrow('The file changed on disk.')
    expect(exited).toBe(false)

    // Failed helper handoff also keeps prepared installer intact for retry.
    await expect(updater.install(version)).rejects.toThrow('did not acknowledge readiness')
    expect(exited).toBe(false)

    // Third attempt succeeds without re-downloading.
    await updater.install(version)
    expect(saveAttempts).toBe(3)
    expect(exited).toBe(true)
    expect(handoffOptions).toBeDefined()
    expect(handoffOptions!.mode).toBe('nsis')
    expect(handoffOptions!.destinationDir).toBe('D:\\Programs\\RimeOptics')
    expect(handoffOptions!.sha256).toBe(installerSha)
    expect(await readFile(handoffOptions!.installerPath)).toEqual(installerBytes)
  })
})
