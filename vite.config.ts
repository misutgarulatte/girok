import { cloudflare } from '@cloudflare/vite-plugin'
import { defineConfig } from 'vite'

// `cf` builds the sync server with the default mode. The Mac and iOS apps contain the editor.
export default defineConfig(({ mode }) => mode !== 'editor' ? { publicDir: false, plugins: [cloudflare()] } : {
  root: 'src',
  base: './',
  publicDir: '../public',
  build: {
    target: 'safari16.1',
    outDir: '../build/editor/dist',
    emptyOutDir: true,
    // File-based WKWebView pages cannot load the editor as an ES module.
    rolldownOptions: { output: { format: 'iife' } },
  },
  plugins: [{
    // WebKit reads only the first format that KaTeX offers for each font.
    name: 'katex-woff2-only',
    enforce: 'pre',
    transform: (code, id) => id.includes('katex.min.css')
      ? code.replace(/,url\([^)]*\) format\("(?:woff|truetype)"\)/g, '') : undefined,
  }, {
    name: 'classic-script',
    transformIndexHtml: {
      order: 'post',
      handler: html => html.replace(/type="module" crossorigin/g, 'defer'),
    },
  }],
})
