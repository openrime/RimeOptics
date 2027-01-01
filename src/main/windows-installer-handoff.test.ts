import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const isWindows = process.platform === 'win32'
const helperPath = path.resolve(__dirname, 'install-update.ps1')

let rootDir = ''
let probeExe = ''
let appExe = ''

const encodePs = (script: string) => Buffer.from(script, 'utf16le').toString('base64')
const psLiteral = (value: string) => `'${value.replaceAll("'", "''")}'`
const exists = (file: string) => access(file).then(() => true, () => false)
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function waitExited(child: ChildProcess, timeoutMs = 14_000): Promise<number | null> {
  const deadline = Date.now() + timeoutMs
  while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
    await sleep(50)
  }
  if (child.exitCode === null && child.signalCode === null) {
    throw new Error('Process did not exit before test deadline')
  }
  return child.exitCode
}

describe.skipIf(!isWindows)('Windows PowerShell installer handoff helper', () => {
  beforeAll(async () => {
    rootDir = await mkdtemp(path.join(tmpdir(), "rimeoptics-handoff-' "))
    probeExe = path.join(rootDir, 'probe.exe')
    appExe = path.join(rootDir, 'RimeOptics.exe')
    const csharpSource = `
using System;
using System.IO;
using System.Diagnostics;
using System.Threading;
public class InstallerProbe {
  public static void Main(string[] args) {
    if (args.Length > 0 && args[0] == "--hold") {
      Thread.Sleep(60000);
      return;
    }
    string tracked = Environment.GetEnvironmentVariable("RIMEOPTICS_TEST_PIDS") ?? "";
    foreach (string rawId in tracked.Split(new char[] { ',' }, StringSplitOptions.RemoveEmptyEntries)) {
      try {
        using (Process p = Process.GetProcessById(int.Parse(rawId))) {
          if (!p.HasExited) Environment.Exit(90);
        }
      } catch (ArgumentException) {}
    }
    string marker = Environment.GetEnvironmentVariable("RIMEOPTICS_INSTALLER_MARKER");
    if (!string.IsNullOrEmpty(marker)) {
      File.WriteAllText(marker, Environment.CommandLine + "\\n---ARGS---\\n" + string.Join("\\n", args));
    }
  }
}
`
    const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows'
    const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const compiled = spawnSync(
      powershell,
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        encodePs(
          `$ErrorActionPreference='Stop'; Add-Type -TypeDefinition ${psLiteral(csharpSource)} -OutputAssembly ${psLiteral(probeExe)} -OutputType ConsoleApplication`,
        ),
      ],
      { windowsHide: true, encoding: 'utf8' },
    )
    expect(compiled.status, compiled.stderr).toBe(0)
    await copyFile(probeExe, appExe)
  }, 20_000)

  afterAll(async () => {
    if (rootDir) {
      await rm(rootDir, { recursive: true, force: true }).catch(() => {})
    }
  })

  for (const mode of ['normal', 'corrupt-digest', 'parent-stuck', 'wrong-destination'] as const) {
    it(
      `NSIS handoff (${mode}): enforces readiness handshake, same-path process isolation, and SHA-256 verification`,
      async () => {
        const staging = path.join(rootDir, `staging-${mode}`)
        await mkdir(staging, { recursive: true })
        const installer = path.join(staging, 'setup.exe')
        await copyFile(probeExe, installer)
        const digest =
          mode === 'corrupt-digest'
            ? '0'.repeat(64)
            : createHash('sha256').update(await readFile(installer)).digest('hex')
        const marker = path.join(rootDir, `marker-${mode}.txt`)

        const parent = spawn(appExe, ['--hold'], { windowsHide: true, stdio: 'ignore' })
        const sibling =
          mode === 'parent-stuck'
            ? spawn(appExe, ['--hold'], { windowsHide: true, stdio: 'ignore' })
            : null

        const otherInstallDir = path.join(rootDir, `other-install-${mode}`)
        await mkdir(otherInstallDir, { recursive: true })
        const otherAppExe = path.join(otherInstallDir, 'RimeOptics.exe')
        await copyFile(probeExe, otherAppExe)
        const unrelated = spawn(otherAppExe, ['--hold'], { windowsHide: true, stdio: 'ignore' })

        const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows'
        const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
        const helper = spawn(
          powershell,
          [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            helperPath,
            '-Mode',
            'nsis',
            '-Installer',
            installer,
            '-Staging',
            staging,
            '-ParentId',
            String(parent.pid),
            '-Digest',
            digest,
            '-Destination',
            mode === 'wrong-destination' ? otherInstallDir : rootDir,
          ],
          {
            windowsHide: true,
            stdio: 'ignore',
            env: {
              ...process.env,
              RIMEOPTICS_INSTALLER_MARKER: marker,
              RIMEOPTICS_TEST_PIDS: [parent.pid, sibling?.pid].filter(Boolean).join(','),
            },
          },
        )

        try {
          if (mode === 'wrong-destination') {
            expect(await waitExited(helper)).toBe(1)
            expect(await exists(path.join(staging, 'helper.ready'))).toBe(false)
            expect(await exists(marker)).toBe(false)
            expect(parent.exitCode).toBeNull()
            expect(await readFile(path.join(staging, 'installer.log'), 'utf8')).toContain(
              'does not match the installation directory',
            )
            return
          }

          const readyFile = path.join(staging, 'helper.ready')
          const readyDeadline = Date.now() + 10_000
          while (!(await exists(readyFile)) && helper.exitCode === null && Date.now() < readyDeadline) {
            await sleep(50)
          }
          expect((await readFile(readyFile, 'utf8')).trim()).toBe(String(helper.pid))
          expect(await exists(marker)).toBe(false)

          const startedWaiting = Date.now()
          if (mode !== 'parent-stuck') {
            parent.kill()
            await waitExited(parent)
          }

          expect(await waitExited(helper)).toBe(mode === 'corrupt-digest' ? 1 : 0)
          if (mode === 'parent-stuck') {
            expect(Date.now() - startedWaiting).toBeGreaterThanOrEqual(4500)
          }

          // Unrelated RimeOptics.exe in a different directory must never be killed.
          expect(unrelated.exitCode).toBeNull()

          if (mode === 'corrupt-digest') {
            expect(await exists(marker)).toBe(false)
            expect(await readFile(path.join(staging, 'installer.log'), 'utf8')).toContain(
              'SHA-256 verification failed',
            )
          } else {
            const output = await readFile(marker, 'utf8')
            const argsSection = output.split('---ARGS---\n')[1]?.trim().split(/\r?\n/) ?? []
            expect(argsSection.slice(0, 3)).toEqual(['/S', '--updated', '--force-run'])
            expect(argsSection.slice(3).join(' ')).toBe(`/D=${rootDir}`)
            expect(await exists(staging)).toBe(false)
          }
        } finally {
          parent.kill()
          sibling?.kill()
          unrelated.kill()
          helper.kill()
          await Promise.all(
            [parent, sibling, unrelated, helper].filter(Boolean).map(proc => waitExited(proc!)),
          )
        }
      },
      25_000,
    )
  }

  it('Portable handoff: waits for both inner Electron process and portable wrapper, replaces exe atomically, and relaunches', async () => {
    const portableDir = path.join(rootDir, 'portable-install')
    const extractedTempDir = path.join(rootDir, 'portable-extracted')
    const staging = path.join(rootDir, 'staging-portable')
    await mkdir(portableDir, { recursive: true })
    await mkdir(extractedTempDir, { recursive: true })
    await mkdir(staging, { recursive: true })

    const innerExe = path.join(extractedTempDir, 'RimeOptics.exe')
    const portableWrapperExe = path.join(portableDir, 'RimeOptics-0.1.0-win-x64-portable.exe')
    const stagedNewPortable = path.join(staging, 'portable-update.exe')
    await copyFile(probeExe, innerExe)
    await copyFile(probeExe, portableWrapperExe)
    await copyFile(probeExe, stagedNewPortable)

    const digest = createHash('sha256').update(await readFile(stagedNewPortable)).digest('hex')
    const marker = path.join(rootDir, 'marker-portable.txt')

    const wrapperProc = spawn(portableWrapperExe, ['--hold'], { windowsHide: true, stdio: 'ignore' })
    const innerProc = spawn(innerExe, ['--hold'], { windowsHide: true, stdio: 'ignore' })

    const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows'
    const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const helper = spawn(
      powershell,
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        helperPath,
        '-Mode',
        'portable',
        '-Installer',
        stagedNewPortable,
        '-Staging',
        staging,
        '-ParentId',
        String(innerProc.pid),
        '-Digest',
        digest,
        '-Destination',
        portableDir,
        '-PortableTarget',
        portableWrapperExe,
      ],
      {
        windowsHide: true,
        stdio: 'ignore',
        env: {
          ...process.env,
          RIMEOPTICS_INSTALLER_MARKER: marker,
          RIMEOPTICS_TEST_PIDS: [innerProc.pid, wrapperProc.pid].join(','),
        },
      },
    )

    try {
      const readyFile = path.join(staging, 'helper.ready')
      const readyDeadline = Date.now() + 10_000
      while (!(await exists(readyFile)) && helper.exitCode === null && Date.now() < readyDeadline) {
        await sleep(50)
      }
      expect((await readFile(readyFile, 'utf8')).trim()).toBe(String(helper.pid))

      innerProc.kill()
      wrapperProc.kill()
      await Promise.all([waitExited(innerProc), waitExited(wrapperProc)])

      expect(await waitExited(helper)).toBe(0)
      // Wait briefly for the detached relaunched portable exe to write its marker.
      const markerDeadline = Date.now() + 5000
      while (!(await exists(marker)) && Date.now() < markerDeadline) {
        await sleep(50)
      }
      expect(await exists(marker)).toBe(true)
      const argsSection = (await readFile(marker, 'utf8')).split('---ARGS---\n')[1]?.trim()
      expect(argsSection).toBe('--updated')
      expect(await exists(staging)).toBe(false)
      expect(
        createHash('sha256').update(await readFile(portableWrapperExe)).digest('hex'),
      ).toBe(digest)
    } finally {
      innerProc.kill()
      wrapperProc.kill()
      helper.kill()
      await Promise.all([innerProc, wrapperProc, helper].map(proc => waitExited(proc)))
    }
  }, 25_000)
})
