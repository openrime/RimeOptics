import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const PUBLIC_RELEASE_TARGETS = ['windows-x86_64']

function validateAdvisoryUrl(value) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error('invalid release advisory URL')
  }
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error('invalid release advisory URL')
  }
  return url
}

export function releaseConfiguration({
  baseVersion,
  releaseId,
  builtAt,
  baseBuildConfig = {},
  endpoint,
  releaseBaseUrl,
  downloadBaseUrl,
  allowHttp = false,
}) {
  if (
    typeof baseVersion !== 'string' ||
    !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(baseVersion) ||
    !Number.isSafeInteger(builtAt) ||
    builtAt <= 0 ||
    typeof releaseId !== 'string' ||
    !/^[0-9A-Za-z-]+$/.test(releaseId) ||
    /^0\d+$/.test(releaseId) ||
    typeof allowHttp !== 'boolean'
  ) {
    throw new Error('invalid release identity')
  }
  if (typeof endpoint !== 'string' || !endpoint || typeof releaseBaseUrl !== 'string' || !releaseBaseUrl) {
    throw new Error('invalid release advisory URL')
  }
  const endpointUrl = validateAdvisoryUrl(endpoint)
  const releaseUrl = validateAdvisoryUrl(releaseBaseUrl)
  if (!allowHttp && (endpointUrl.protocol !== 'https:' || releaseUrl.protocol !== 'https:')) {
    throw new Error('invalid release advisory URL')
  }
  if (downloadBaseUrl !== undefined) {
    if (typeof downloadBaseUrl !== 'string' || !downloadBaseUrl) {
      throw new Error('invalid release advisory URL')
    }
    const downloadUrl = validateAdvisoryUrl(downloadBaseUrl)
    if (
      (!allowHttp && downloadUrl.protocol !== 'https:') ||
      (endpointUrl.protocol === 'https:' && downloadUrl.protocol !== 'https:')
    ) {
      throw new Error('invalid release advisory URL')
    }
  }
  return {
    ...baseBuildConfig,
    extraMetadata: {
      ...(baseBuildConfig.extraMetadata ?? {}),
      version: `${baseVersion}-${releaseId}`,
      rimeopticsReleaseAdvisory: {
        builtAt,
        endpoint,
        releaseBaseUrl,
        ...(downloadBaseUrl ? { downloadBaseUrl } : {}),
        ...(allowHttp ? { allowHttp: true } : {}),
      },
    },
  }
}

async function sha256File(filePath) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}

function isIgnoredBuildOutput(entryName) {
  return (
    entryName.startsWith('.') ||
    entryName === 'latest.json' ||
    entryName.endsWith('.sha256') ||
    entryName.endsWith('.blockmap') ||
    entryName.endsWith('.yml') ||
    entryName.endsWith('.yaml') ||
    entryName.includes('__uninstaller')
  )
}

export async function releaseManifest({
  directory,
  version,
  builtAt,
  tag,
  productName = 'RimeOptics',
}) {
  if (
    typeof version !== 'string' ||
    !version ||
    !Number.isSafeInteger(builtAt) ||
    builtAt <= 0 ||
    typeof tag !== 'string' ||
    !(tag === `v${version}` || (/^release-\d{8}-[0-9a-f]{6}$/.test(tag) && version.endsWith(`-${tag.slice(8)}`)))
  ) {
    throw new Error('invalid release manifest identity')
  }
  const platforms = []
  const installers = {}
  const entries = await readdir(directory, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (entry.name === 'win-unpacked' || entry.name.startsWith('.')) continue
      for (const child of await readdir(path.join(directory, entry.name), {
        recursive: true,
        withFileTypes: true,
      })) {
        if (!child.isFile() || isIgnoredBuildOutput(child.name)) continue
        await recordArtifact(
          path.join(child.parentPath ?? path.join(directory, entry.name), child.name),
          child.name,
        )
      }
      continue
    }
    if (!entry.isFile() || isIgnoredBuildOutput(entry.name)) continue
    await recordArtifact(path.join(directory, entry.name), entry.name)
  }

  async function recordArtifact(installerPath, fileName) {
    let channel = null
    if (
      (fileName.endsWith('-win-x64-setup.exe') ||
        (fileName.endsWith('-setup.exe') && fileName.includes('_x64')))
    ) {
      if (
        fileName !== `${productName}-${version}-win-x64-setup.exe` &&
        fileName !== `${productName}_${version}_x64-setup.exe`
      ) {
        throw new Error('installer version does not match release')
      }
      channel = 'windows-x86_64'
    } else if (fileName.endsWith('-win-x64-portable.exe')) {
      if (fileName !== `${productName}-${version}-win-x64-portable.exe`) {
        throw new Error('portable executable version does not match release')
      }
      channel = 'windows-x86_64-portable'
    } else {
      throw new Error(`unexpected release artifact: ${fileName}`)
    }

    if (installers[channel]) {
      throw new Error(`duplicate release artifact for ${channel}`)
    }
    const { size } = await stat(installerPath)
    if (!size) throw new Error('empty installer')
    installers[channel] = {
      file: fileName,
      size,
      sha256: await sha256File(installerPath),
    }
    if (!platforms.includes('windows-x86_64')) {
      platforms.push('windows-x86_64')
    }
  }

  if (platforms.length === 0) {
    throw new Error('no release installers found')
  }

  return {
    version,
    pub_date: new Date(builtAt * 1000).toISOString(),
    tag,
    platforms,
    installers,
  }
}

async function main() {
  const builtAt = Number(process.env.RIMEOPTICS_UPDATE_BUILT_AT)
  const releaseId = String(process.env.RIMEOPTICS_RELEASE_ID ?? '').trim()
  const repo = String(process.env.RIMEOPTICS_REPO ?? 'openrime/RimeOptics').trim()
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    throw new Error('invalid release repository')
  }
  const pkg = JSON.parse(
    await readFile(new URL('../package.json', import.meta.url), 'utf8'),
  )
  const version = `${pkg.version}-${releaseId}`
  const command = process.argv[2]

  if (command === 'prepare') {
    const config = releaseConfiguration({
      baseVersion: pkg.version,
      releaseId,
      builtAt,
      baseBuildConfig: pkg.build,
      endpoint: `https://github.com/${repo}/releases/latest/download/latest.json`,
      releaseBaseUrl: `https://github.com/${repo}/releases/tag`,
      downloadBaseUrl: `https://github.com/${repo}/releases/download`,
    })
    await mkdir('.stage', { recursive: true })
    await writeFile('.stage/desktop-release.json', JSON.stringify(config, null, 2))
  } else if (command === 'manifest') {
    const directory = process.argv[3] || 'release'
    const tag =
      process.env.RIMEOPTICS_RELEASE_TAG ||
      (releaseId === 'pr' ? `v${version}` : `release-${releaseId}`)
    const manifest = await releaseManifest({
      directory,
      version,
      builtAt,
      tag,
      productName: pkg.build?.productName ?? 'RimeOptics',
    })
    if (!manifest.installers['windows-x86_64'] || !manifest.installers['windows-x86_64-portable']) {
      throw new Error('expected both Windows NSIS setup and portable release artifacts')
    }
    await writeFile(path.join(directory, 'latest.json'), JSON.stringify(manifest, null, 2) + '\n')
  } else {
    throw new Error('expected prepare or manifest')
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
