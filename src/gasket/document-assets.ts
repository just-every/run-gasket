import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import type { Plugin } from 'vite'

const resolve = createRequire(import.meta.url).resolve
const assets = {
  'ocr.js': 'tesseract.js/dist/tesseract.esm.min.js',
  'ocr-worker.js': 'tesseract.js/dist/worker.min.js',
  'ocr-core.wasm.js': 'tesseract.js-core/tesseract-core-lstm.wasm.js',
  'eng.traineddata.gz': '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
  'pdf.mjs': 'pdfjs-dist/build/pdf.min.mjs',
  'pdf-worker.mjs': 'pdfjs-dist/build/pdf.worker.min.mjs',
  'ocr-license.txt': 'tesseract.js/LICENSE.md',
  'ocr-core-license.txt': 'tesseract.js-core/LICENSE',
  'pdf-license.txt': 'pdfjs-dist/LICENSE',
}
const directory = 'document-reader'

// Ship only the browser files this reader uses. No CDN is needed at runtime.
export function documentAssets(): Plugin {
  return {
    name: 'local-purchasing-document-assets',
    applyToEnvironment: environment => environment.name === 'client',
    configureServer(server) {
      server.middlewares.use('/' + directory, async (request, response, next) => {
        const name = request.url?.split('?')[0].slice(1) as keyof typeof assets
        if (!Object.hasOwn(assets, name)) return next()
        try {
          const bytes = await readFile(resolve(assets[name]))
          response.setHeader('Content-Type', name.endsWith('.gz') ? 'application/octet-stream' : name.endsWith('.txt') ? 'text/plain' : 'text/javascript')
          response.end(bytes)
        } catch (error) { next(error) }
      })
    },
    async generateBundle() {
      for (const [name, path] of Object.entries(assets)) {
        this.emitFile({ type: 'asset', fileName: directory + '/' + name, source: await readFile(resolve(path)) })
      }
    },
  }
}
