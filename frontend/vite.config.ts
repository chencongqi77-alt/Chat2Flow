import { defineConfig, type PreviewServer, type ViteDevServer } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const frontend = fileURLToPath(new URL('.', import.meta.url))
const officialWeb = resolve(frontend, '../reference/KESearch/Deal_survey/src/deal_survey/web')

const proxy = {
  '/api': { target: `http://127.0.0.1:${process.env.BACKEND_PORT || 8080}` },
}
const server = { host: '127.0.0.1', port: Number(process.env.FRONTEND_PORT || 5173), strictPort: true, proxy }

function readerBookmark(server:ViteDevServer|PreviewServer) {
  server.middlewares.use((request, _response, next) => {
    if (request.url?.split('?')[0] === '/reader.html') request.url = '/index.html'
    next()
  })
}

export default defineConfig({
  plugins: [react(), {name:'reader-bookmark',configureServer:readerBookmark,configurePreviewServer:readerBookmark}],
  resolve: { alias: [{ find: /^\/web\/(style\.css(?:\?inline)?)$/, replacement: officialWeb + '/$1' }] },
  server: { ...server, fs: { allow: [frontend, resolve(officialWeb,'style.css')] } },
  preview: server,
})
