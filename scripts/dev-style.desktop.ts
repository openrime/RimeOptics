import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { createServer } from 'vite'
import { _electron } from 'playwright'
import config from '../electron.vite.config'

test('development CSS injection uses CSP nonce and survives reload', { timeout: 45000 }, async () => {
  const resolved = typeof config === 'function' ? await config({ command: 'serve', mode: 'development' }) : config
  const root = process.cwd()
  const profile = join(root, '.thinkrail/context/_dev-style', String(Date.now()))
  await mkdir(profile, { recursive: true })
  const server = await createServer({ ...resolved.renderer, configFile: false, root: join(root, 'src/renderer'), server: { host: 'localhost', port: 0 } })
  await server.listen()
  const env = Object.fromEntries(Object.entries(process.env).filter(([key,value]) => value !== undefined && !/^(ELECTRON_RUN_AS_NODE|ELECTRON_RENDERER_URL)$/i.test(key))) as Record<string,string>
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
  try {
    app = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--user-data-dir=${profile}`], cwd: root, env: { ...env, ELECTRON_RENDERER_URL: server.resolvedUrls!.local[0] } })
    const page = await app.firstWindow()
    for (let pass = 0; pass < 2; pass++) {
      await page.getByRole('heading', { name: 'Native components', exact: true }).waitFor()
      await page.waitForFunction(() => getComputedStyle(document.querySelector('.app')!).display === 'flex')
      const state = await page.evaluate(() => {
        const style = document.querySelector<HTMLStyleElement>('style[data-vite-dev-id]')
        return { nonce: style?.nonce, policy: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content'), layout: getComputedStyle(document.querySelector('.workbench')!).display }
      })
      assert.ok(state.nonce)
      assert.ok(state.policy?.includes(`'nonce-${state.nonce}'`))
      assert.ok(!state.policy?.includes("'unsafe-inline'"))
      assert.equal(state.layout, 'grid')
      await page.screenshot({ path: join(profile, `development-${pass}.png`) })
      if (!pass) await page.reload()
    }
  } finally { await app?.close(); await server.close() }
})
