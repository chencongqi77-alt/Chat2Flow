import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const frontend = fileURLToPath(new URL('.', import.meta.url))
const officialWeb = resolve(frontend, '../reference/KESearch/Deal_survey/src/deal_survey/web')
const surveyLibrary = resolve(frontend, '../reference/KESearch/SurveyLibrary')

const proxy = {
  '/api': { target: `http://127.0.0.1:${process.env.BACKEND_PORT || 8080}` },
}
const server = { host: '127.0.0.1', port: Number(process.env.FRONTEND_PORT || 5173), strictPort: true, proxy }

export default defineConfig({
  plugins: [react()],
  resolve: { alias: [{ find: /^\/web\//, replacement: officialWeb + '/' }] },
  build: {
    rolldownOptions: { input: ['index.html', 'reader.html', 'integration.html'].map(file => resolve(frontend, file)) },
  },
  server: { ...server, fs: { allow: [frontend, officialWeb, surveyLibrary] } },
  preview: server,
})
