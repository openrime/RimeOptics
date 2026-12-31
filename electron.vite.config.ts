import { defineConfig } from 'electron-vite'
import { randomBytes } from 'node:crypto'

export default defineConfig(({ command }) => {
  const nonce = randomBytes(24).toString('base64')
  return {
    main: {
      build: {
        externalizeDeps: {
          exclude: ['rimeagent', 'nanoid']
        }
      }
    },
    preload: {},
    renderer: command === 'serve' ? {
      html: { cspNonce: nonce },
      plugins: [{
        name: 'development-style-nonce',
        transformIndexHtml: {
          order: 'pre',
          handler: html => html.replace("style-src 'self'", `style-src 'self' 'nonce-${nonce}'`)
        }
      }]
    } : {}
  }
})
