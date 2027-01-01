export type InstallerChannel = 'windows-x86_64' | 'windows-x86_64-portable'

export interface DistributorSettings {
  endpoint: string
  releaseBaseUrl: string
  downloadBaseUrl?: string | null
  allowHttp: boolean
}

export interface ReleaseAdvisoryConfig extends DistributorSettings {
  builtAt: number
  platform: string
  installerChannel: InstallerChannel
}

export interface ReleaseInstaller {
  file: string
  size: number
  sha256: string
}

export interface ReleaseNotice {
  version: string
  pub_date: string
  tag: string
  platforms: string[]
  installers?: Record<string, ReleaseInstaller>
}

export interface ReleaseOffer {
  version: string
  tag: string
  url: string
  canInstall: boolean
}

export type AppUpdateRequest =
  | { kind: 'info' }
  | { kind: 'check' }
  | { kind: 'download'; version: string }
  | { kind: 'install'; version: string }
  | { kind: 'openRelease'; version: string }

export interface UpdateProgress {
  received: number
  total: number
}

export type AppUpdateEvent =
  | { kind: 'openAbout' }
  | { kind: 'progress'; progress: UpdateProgress }

export interface AppUpdateInfo {
  currentVersion: string
  supported: boolean
  installMode: 'nsis' | 'portable' | 'unsupported'
}

export interface AppUpdateCheckResult {
  offer: { version: string; canInstall: boolean } | null
}

export const MAX_INSTALLER_BYTES = 2 * 1024 * 1024 * 1024
export const MAX_MANIFEST_BYTES = 64 * 1024

export const DEFAULT_DISTRIBUTOR_SETTINGS: DistributorSettings = Object.freeze({
  endpoint: 'https://github.com/openrime/RimeOptics/releases/latest/download/latest.json',
  releaseBaseUrl: 'https://github.com/openrime/RimeOptics/releases/tag',
  downloadBaseUrl: 'https://github.com/openrime/RimeOptics/releases/download',
  allowHttp: false,
})

export function validateAppUpdateRequest(raw: unknown): AppUpdateRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid application update request.')
  }
  const value = raw as Record<string, unknown>
  const keys = Object.keys(value)
  if (value.kind === 'info' || value.kind === 'check') {
    if (keys.length !== 1) throw new Error('Invalid application update request.')
    return { kind: value.kind }
  }
  if (value.kind === 'download' || value.kind === 'install' || value.kind === 'openRelease') {
    if (
      keys.length !== 2 ||
      typeof value.version !== 'string' ||
      !versionBase(value.version) ||
      value.version.length > 128
    ) {
      throw new Error('Invalid application update version.')
    }
    return { kind: value.kind, version: value.version }
  }
  throw new Error('Invalid application update request.')
}

/** Malformed embedded distributor configuration fails closed instead of falling back to public GitHub. */
export function parseDistributorSettings(raw: unknown): DistributorSettings {
  if (raw === undefined || raw === null) {
    return { ...DEFAULT_DISTRIBUTOR_SETTINGS }
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid distributor release advisory configuration')
  }
  const record = raw as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!['endpoint', 'releaseBaseUrl', 'downloadBaseUrl', 'allowHttp', 'builtAt'].includes(key)) {
      throw new Error('Invalid distributor release advisory configuration')
    }
  }
  if (
    typeof record.endpoint !== 'string' ||
    !record.endpoint ||
    typeof record.releaseBaseUrl !== 'string' ||
    !record.releaseBaseUrl
  ) {
    throw new Error('Invalid distributor release advisory configuration')
  }
  if (
    record.downloadBaseUrl !== undefined &&
    record.downloadBaseUrl !== null &&
    (typeof record.downloadBaseUrl !== 'string' || !record.downloadBaseUrl)
  ) {
    throw new Error('Invalid distributor release advisory configuration')
  }
  if (record.allowHttp !== undefined && typeof record.allowHttp !== 'boolean') {
    throw new Error('Invalid distributor release advisory configuration')
  }
  const allowHttp = record.allowHttp === true
  validateHttpOrHttpsUrl(record.endpoint)
  validateHttpOrHttpsUrl(record.releaseBaseUrl)
  if (typeof record.downloadBaseUrl === 'string') {
    validateHttpOrHttpsUrl(record.downloadBaseUrl)
  }
  return {
    endpoint: record.endpoint,
    releaseBaseUrl: record.releaseBaseUrl,
    downloadBaseUrl: typeof record.downloadBaseUrl === 'string' ? record.downloadBaseUrl : undefined,
    allowHttp,
  }
}

function validateHttpOrHttpsUrl(value: string): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('Invalid distributor URL')
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid distributor URL')
  }
  return url
}

export function validateDistributorUrl(value: string, allowHttp: boolean): URL {
  const url = validateHttpOrHttpsUrl(value)
  const allowed = url.protocol === 'https:' || (allowHttp && url.protocol === 'http:')
  if (!allowed) {
    throw new Error('Automatic installation requires a configured HTTPS distributor')
  }
  return url
}

export function versionBase(version: string): [number, number, number] | null {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+)?$/.exec(version)
  if (!match) return null
  const base = [Number(match[1]), Number(match[2]), Number(match[3])] as [number, number, number]
  return base.every(Number.isSafeInteger) ? base : null
}

function releaseTagSuffix(tag: string): { kind: 'commit'; releaseId: string } | { kind: 'timestamp'; timestamp: string } | null {
  const commitMatch = /^release-(\d{8}-[0-9a-f]{6})$/.exec(tag)
  if (commitMatch) return { kind: 'commit', releaseId: commitMatch[1] }
  const timestampMatch = /^(?:daily|build)-(\d{12})$/.exec(tag)
  if (timestampMatch) return { kind: 'timestamp', timestamp: timestampMatch[1] }
  return null
}

export function validReleaseTag(tag: string, version: string): boolean {
  if (tag === `v${version}`) return true
  const suffix = releaseTagSuffix(tag)
  if (!suffix) return false
  if (suffix.kind === 'commit') {
    return version.endsWith(`-${suffix.releaseId}`)
  }
  return true
}

export function validWindowsInstallerFile(
  tag: string,
  version: string,
  file: string,
  channel: InstallerChannel,
  productName = 'RimeOptics',
): boolean {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.exe$/.test(file) || file.includes('..')) {
    return false
  }
  if (channel === 'windows-x86_64-portable') {
    if (!validReleaseTag(tag, version)) return false
    return file === `${productName}-${version}-win-x64-portable.exe`
  }
  if (tag === `v${version}` || /^release-\d{8}-[0-9a-f]{6}$/.test(tag)) {
    if (!validReleaseTag(tag, version)) return false
    return (
      file === `${productName}-${version}-win-x64-setup.exe` ||
      file === `${productName}_${version}_x64-setup.exe`
    )
  }
  const suffix = releaseTagSuffix(tag)
  if (!suffix || suffix.kind !== 'timestamp') return false
  const lower = file.toLowerCase()
  return lower.includes('setup') && lower.includes('x64') && file.endsWith(`-${suffix.timestamp}.exe`)
}

/** Installer URLs and local paths remain main-owned; release metadata never supplies a URL. */
export function releaseOffer(
  raw: unknown,
  config: ReleaseAdvisoryConfig,
  currentVersion: string,
  productName = 'RimeOptics',
): ReleaseOffer | null {
  if (typeof raw !== 'object' || !raw || Array.isArray(raw)) {
    throw new Error('invalid release metadata')
  }
  const value = raw as Partial<ReleaseNotice>
  const current = versionBase(currentVersion)
  const next = typeof value.version === 'string' ? versionBase(value.version) : null
  if (
    typeof value.version !== 'string' ||
    !next ||
    !current ||
    typeof value.tag !== 'string' ||
    !validReleaseTag(value.tag, value.version) ||
    typeof value.pub_date !== 'string' ||
    !Number.isFinite(Date.parse(value.pub_date)) ||
    !Array.isArray(value.platforms) ||
    !value.platforms.every(platform => typeof platform === 'string')
  ) {
    throw new Error('invalid release metadata')
  }
  if (!value.platforms.includes(config.platform)) return null
  let baseOrder = 0
  for (let i = 0; i < 3; i++) {
    if (next[i] !== current[i]) {
      baseOrder = next[i] > current[i] ? 1 : -1
      break
    }
  }
  if (
    baseOrder < 0 ||
    value.version === currentVersion ||
    (baseOrder === 0 && Date.parse(value.pub_date) <= config.builtAt * 1000)
  ) {
    return null
  }
  const base = validateHttpOrHttpsUrl(config.releaseBaseUrl)
  const installer = value.installers?.[config.installerChannel]
  const allowedProtocols = config.allowHttp ? ['https:', 'http:'] : ['https:']
  let secureDistributor = false
  if (config.downloadBaseUrl) {
    try {
      const downloadBase = validateHttpOrHttpsUrl(config.downloadBaseUrl)
      const endpointUrl = validateHttpOrHttpsUrl(config.endpoint)
      secureDistributor =
        allowedProtocols.includes(downloadBase.protocol) &&
        allowedProtocols.includes(endpointUrl.protocol) &&
        (endpointUrl.protocol !== 'https:' || downloadBase.protocol === 'https:')
    } catch {
      secureDistributor = false
    }
  }
  return {
    version: value.version,
    tag: value.tag,
    url: `${base.href.replace(/\/$/, '')}/${encodeURIComponent(value.tag)}`,
    canInstall:
      config.platform === 'windows-x86_64' &&
      secureDistributor &&
      Boolean(
        installer &&
          typeof installer.file === 'string' &&
          validWindowsInstallerFile(value.tag, value.version, installer.file, config.installerChannel, productName) &&
          Number.isSafeInteger(installer.size) &&
          installer.size > 0 &&
          installer.size <= MAX_INSTALLER_BYTES &&
          typeof installer.sha256 === 'string' &&
          /^[a-f0-9]{64}$/i.test(installer.sha256),
      ),
  }
}

export function selectInstaller(
  raw: unknown,
  requestedVersion: string,
  currentVersion: string,
  config: ReleaseAdvisoryConfig,
  productName = 'RimeOptics',
): { notice: ReleaseNotice; installer: ReleaseInstaller; downloadUrl: string } {
  if (config.platform !== 'windows-x86_64') {
    throw new Error('Unsupported installer platform')
  }
  const endpoint = validateDistributorUrl(config.endpoint, Boolean(config.allowHttp))
  if (!config.downloadBaseUrl) {
    throw new Error('No distributor download URL configured')
  }
  const downloadBase = validateDistributorUrl(config.downloadBaseUrl, Boolean(config.allowHttp))
  if (endpoint.protocol === 'https:' && downloadBase.protocol !== 'https:') {
    throw new Error('Automatic installation requires a configured HTTPS distributor')
  }
  let offer: ReleaseOffer | null
  try {
    offer = releaseOffer(raw, config, currentVersion, productName)
  } catch {
    throw new Error('Release changed or is not a newer compatible Windows release')
  }
  const notice = raw as ReleaseNotice
  if (!offer || offer.version !== requestedVersion) {
    throw new Error('Release changed or is not a newer compatible Windows release')
  }
  const installer = notice.installers?.[config.installerChannel]
  if (!installer || !offer.canInstall) {
    throw new Error('Invalid Windows installer identity, size or checksum')
  }
  const downloadUrl = `${downloadBase.href.replace(/\/$/, '')}/${encodeURIComponent(notice.tag)}/${encodeURIComponent(installer.file)}`
  return {
    notice,
    installer: {
      file: installer.file,
      size: installer.size,
      sha256: installer.sha256.toLowerCase(),
    },
    downloadUrl,
  }
}
