import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Do not discover exported review snapshots or generated evidence as tests.
    include: ['src/**/*.test.{ts,tsx}'],
    fileParallelism: !process.env.CI,
  },
})
