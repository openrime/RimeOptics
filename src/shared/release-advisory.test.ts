import { describe, expect, it } from 'vitest'
import {
  MAX_INSTALLER_BYTES,
  parseDistributorSettings,
  releaseOffer,
  selectInstaller,
  validateAppUpdateRequest,
  type ReleaseAdvisoryConfig,
} from './release-advisory'

const baseConfig: ReleaseAdvisoryConfig = {
  endpoint: 'https://example.test/latest.json',
  releaseBaseUrl: 'https://example.test/releases/tag',
  platform: 'windows-x86_64',
  installerChannel: 'windows-x86_64',
  builtAt: 1000,
  allowHttp: false,
}

const commitNotice = {
  version: '0.1.0-20270102-abcdef',
  tag: 'release-20270102-abcdef',
  pub_date: new Date(1001 * 1000).toISOString(),
  platforms: ['windows-x86_64'],
}

describe('release-advisory', () => {
  it('orders same-base commit-suffixed versions by build timestamp rather than lexical order', () => {
    expect(releaseOffer(commitNotice, baseConfig, '0.1.0-20270101-ffffff')?.version).toBe(
      commitNotice.version,
    )
    expect(
      releaseOffer(
        { ...commitNotice, pub_date: new Date(999 * 1000).toISOString() },
        baseConfig,
        '0.1.0-20270101-000000',
      ),
    ).toBeNull()
    expect(releaseOffer(commitNotice, baseConfig, commitNotice.version)).toBeNull()
    expect(releaseOffer(commitNotice, baseConfig, '0.2.0-20270101-aaaaaa')).toBeNull()
    expect(releaseOffer(commitNotice, baseConfig, '0.0.9-20270109-ffffff')).not.toBeNull()
  })

  it('constructs release page URLs strictly from distributor config and rejects malformed notices', () => {
    expect(
      releaseOffer({ ...commitNotice, url: 'file:///evil.exe' }, baseConfig, '0.0.9')?.url,
    ).toBe('https://example.test/releases/tag/release-20270102-abcdef')

    expect(
      releaseOffer({ ...commitNotice, platforms: ['darwin-aarch64'] }, baseConfig, '0.0.9'),
    ).toBeNull()

    for (const bad of [
      { ...commitNotice, tag: '../../evil' },
      { ...commitNotice, tag: 'release-20270102-111111' }, // tag suffix does not match version suffix
      { ...commitNotice, version: 'floating-main' },
      { ...commitNotice, pub_date: 'invalid' },
      { ...commitNotice, platforms: null },
    ]) {
      expect(() => releaseOffer(bad, baseConfig, '0.0.9')).toThrow()
    }
  })

  it('never silently falls back to public GitHub when distributor configuration is malformed', () => {
    expect(() =>
      parseDistributorSettings({ endpoint: 'http://releases.invalid/latest.json' }),
    ).toThrow()
    expect(() =>
      parseDistributorSettings({
        endpoint: 'https://user:pass@releases.invalid/latest.json',
        releaseBaseUrl: 'https://releases.invalid/releases',
      }),
    ).toThrow()
    expect(() =>
      parseDistributorSettings({
        endpoint: 'https://releases.invalid/latest.json?token=1',
        releaseBaseUrl: 'https://releases.invalid/releases',
      }),
    ).toThrow()

    const configured = parseDistributorSettings({
      endpoint: 'http://releases.invalid/latest.json',
      releaseBaseUrl: 'http://releases.invalid/releases',
    })
    expect(configured.endpoint).toBe('http://releases.invalid/latest.json')
    expect(configured.downloadBaseUrl).toBeUndefined()
    expect(configured.allowHttp).toBe(false)

    const defaults = parseDistributorSettings(undefined)
    expect(defaults.endpoint).toBe(
      'https://github.com/openrime/RimeOptics/releases/latest/download/latest.json',
    )
    expect(defaults.allowHttp).toBe(false)
  })

  it('offers automatic installation only for verified Windows NSIS or portable channel metadata', () => {
    const installConfig: ReleaseAdvisoryConfig = {
      ...baseConfig,
      downloadBaseUrl: 'https://example.test/releases/download',
    }
    const ready = {
      ...commitNotice,
      installers: {
        'windows-x86_64': {
          file: `RimeOptics-${commitNotice.version}-win-x64-setup.exe`,
          size: 1024,
          sha256: 'a'.repeat(64),
        },
        'windows-x86_64-portable': {
          file: `RimeOptics-${commitNotice.version}-win-x64-portable.exe`,
          size: 2048,
          sha256: 'b'.repeat(64),
        },
      },
    }

    expect(releaseOffer(ready, installConfig, '0.0.9')?.canInstall).toBe(true)
    expect(
      releaseOffer(
        ready,
        { ...installConfig, installerChannel: 'windows-x86_64-portable' },
        '0.0.9',
      )?.canInstall,
    ).toBe(true)
    expect(releaseOffer(ready, baseConfig, '0.0.9')?.canInstall).toBe(false)
    expect(releaseOffer(commitNotice, installConfig, '0.0.9')?.canInstall).toBe(false)

    // HTTP requires explicit allowHttp and never permits HTTPS -> HTTP downgrade.
    expect(
      releaseOffer(
        ready,
        { ...installConfig, endpoint: 'http://example.test/latest.json' },
        '0.0.9',
      )?.canInstall,
    ).toBe(false)
    expect(
      releaseOffer(
        ready,
        {
          ...installConfig,
          endpoint: 'http://example.test/latest.json',
          downloadBaseUrl: 'http://example.test/releases/download',
          allowHttp: true,
        },
        '0.0.9',
      )?.canInstall,
    ).toBe(true)
    expect(
      releaseOffer(
        ready,
        {
          ...installConfig,
          endpoint: 'https://example.test/latest.json',
          downloadBaseUrl: 'http://example.test/releases/download',
          allowHttp: true,
        },
        '0.0.9',
      )?.canInstall,
    ).toBe(false)

    // Reject path traversal, wrong channel filename, oversized binary, or bad SHA-256.
    for (const badInstaller of [
      { ...ready.installers['windows-x86_64'], file: '../../evil.exe' },
      { ...ready.installers['windows-x86_64'], file: `RimeOptics-${commitNotice.version}-win-x64-portable.exe` },
      { ...ready.installers['windows-x86_64'], size: MAX_INSTALLER_BYTES + 1 },
      { ...ready.installers['windows-x86_64'], sha256: 'bad' },
    ]) {
      expect(
        releaseOffer(
          { ...ready, installers: { 'windows-x86_64': badInstaller } },
          installConfig,
          '0.0.9',
        )?.canInstall,
      ).toBe(false)
    }

    const selected = selectInstaller(ready, commitNotice.version, '0.0.9', installConfig)
    expect(selected.downloadUrl).toBe(
      `https://example.test/releases/download/${commitNotice.tag}/RimeOptics-${commitNotice.version}-win-x64-setup.exe`,
    )
    expect(() => selectInstaller(ready, '0.1.0-20270102-other', '0.0.9', installConfig)).toThrow()
  })

  it('validates renderer IPC update requests strictly', () => {
    expect(validateAppUpdateRequest({ kind: 'info' })).toEqual({ kind: 'info' })
    expect(validateAppUpdateRequest({ kind: 'check' })).toEqual({ kind: 'check' })
    expect(
      validateAppUpdateRequest({ kind: 'download', version: '0.1.0-20270102-abcdef' }),
    ).toEqual({ kind: 'download', version: '0.1.0-20270102-abcdef' })
    expect(() => validateAppUpdateRequest({ kind: 'info', extra: 1 })).toThrow()
    expect(() => validateAppUpdateRequest({ kind: 'download', version: '../../evil' })).toThrow()
    expect(() => validateAppUpdateRequest(null)).toThrow()
  })
})
