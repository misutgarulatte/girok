import { bindings, defineConfig } from 'cf/config'
import { databases } from './server/databases.ts'
import * as entrypoint from './server/worker.ts' with { type: 'cf-worker' }

export default defineConfig(({ mode, isPreview }) => {
  // Branch previews run unfinished code, so they get storage of their own instead of the real notes.
  const suffix = isPreview ? '-preview' : ''
  const database = mode === 'development' ? databases.local : isPreview ? databases.preview : databases.live
  return {
    worker: {
      name: 'girok',
      entrypoint,
      compatibilityDate: '2026-12-01',
      assets: { runWorkerFirst: ['/api/*'] },
      env: {
        // Without an ID, the name decides.
        DB: bindings.d1({ name: 'girok' + suffix, id: database || undefined }),
        NOTES: bindings.r2({ name: 'girok-notes' + suffix }),
        SYNC_KEY: bindings.secret(),
      },
    },
  }
})
