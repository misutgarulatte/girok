import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { cloudflare } from '@cloudflare/vite-plugin'
import { defineConfig } from 'vite'

export default defineConfig(({ mode }) => ({
  base: './',
  build: {
    target: 'safari16.1',
    ...(mode === 'macos' ? {
      outDir: 'build/editor/dist',
      // File-based WKWebView pages cannot load the editor as an ES module.
      rolldownOptions: { output: { format: 'iife' } },
    } : {}),
  },
  plugins: mode === 'macos' ? [{
    name: 'macos-editor-page',
    transformIndexHtml: {
      order: 'pre',
      handler: html => html
        .replace(/<!-- browser-ui -->[\s\S]*?<!-- \/browser-ui -->/g, '')
        .replace('<body>', '<body class="native-editor">')
        .replace('/src/main.ts', '/src/native-editor.ts'),
    },
  }, {
    name: 'macos-classic-script',
    transformIndexHtml: {
      order: 'post',
      handler: html => html.replace(/type="module" crossorigin/g, 'defer'),
    },
  }] : [cloudflare(), {
    name: 'service-worker',
    apply: 'build',
    applyToEnvironment: environment => environment.name === 'client',
    generateBundle(_, bundle) {
      // Every browser that runs service workers reads WOFF2, so the older copies of the math fonts can stay online.
      const files = ['./', './manifest.webmanifest', './icons/180.png', './icons/192.png', './icons/512.png',
        './fonts/nanummyeongjo/NanumMyeongjo-ExtraBold.ttf',
        ...Object.keys(bundle).filter(name => /\.(js|css|woff2)$/.test(name)).map(name => './' + name)]
      const source = readFileSync('src/service-worker.js', 'utf8').replace('__FILES__', () => JSON.stringify(files))
      // The page itself has no hash in its name, so its contents have to change the version.
      const version = createHash('sha256').update(source + readFileSync('index.html', 'utf8')).digest('hex').slice(0, 12)
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: source.replace('__VERSION__', version) })
    },
  }],
}))
