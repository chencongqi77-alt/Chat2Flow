import type { Viewer } from '@embedpdf/viewer-react'
import type { SelectionHostCapability } from '@embedpdf/plugin-selection/contract/host'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import {mockArchitectureNotes} from './architectureNote'

export const ragSurveyJob = '17417517e14f53e1b974d6bcb634bc8c'

export async function requireRagSurvey({request}:{request:APIRequestContext}) {
  await requireParsedSurvey(request, ragSurveyJob, 'Gao 等人的 RAG 综述')
}

export async function requireParsedSurvey(request: APIRequestContext, id: string, title: string) {
  const response = await request.get('/api/jobs/' + id)
  test.skip(response.status() === 404, '本机尚未准备' + title)
  expect(response.ok()).toBeTruthy()
  const job = await response.json()
  test.skip(!job.has_reader || !job.has_pdf, title + '尚未准备好 PDF 和解析结果')
}

// A simulated session has no server cookie. The viewer loads both reads even
// with the notes tab closed, so a real 401 would reload the entire reader.
export async function mockEmptyNotebook(page: Page, id: string) {
  await page.route('**/api/reading-records/notebooks', route =>
    route.request().method() === 'GET' ? route.fulfill({json:[]}) : route.fallback())
  await page.route('**/api/reading-records/' + id + '/notebook', route =>
    route.request().method() === 'GET'
      ? route.fulfill({json:{documentVersion:'test-v1', revision:0, body:null}})
      : route.fallback())
}

export async function mockParsedSurvey(page: Page, id: string, title: string) {
  const job = {id, title, status:'ready', has_pdf:true, has_reader:true}
  const prefix = '**/api/jobs/' + id
  await mockArchitectureNotes(page,id,{})
  await mockEmptyNotebook(page,id)
  await page.route(prefix, route => route.fulfill({json: job}))
  await page.route(prefix + '/reading-history', route => route.fulfill({status:204}))
  await page.route(prefix + '/outline', route => route.fulfill({json:{pages:3, sections:[]}}))
  await page.route(prefix + '/reading-citations', route => route.fulfill({json:{blocks:[], sections:{}, references:{}}}))
  const sample = fileURLToPath(new URL('../../backend/src/main/resources/sample.pdf', import.meta.url))
  await page.route(prefix + '/pdf', route => route.fulfill({path:sample, contentType:'application/pdf'}))
  return job
}

// Coordinates in the second page of the bundled graph/LLM survey, independent of zoom.
export async function selectSurveyText(page:Page, from:[number, number], to:[number, number]) {
  const lens=page.locator('.note-lens')
  let points: {x:number; y:number}[] = []
  await expect.poll(async () => {
    points = await lens.evaluate((el, coords) => {
      const host = el.parentElement!.querySelector('embedpdf-viewer') as HTMLElement & {viewer:Viewer}
      const id = host.viewer.documents.getActive()!.id
      const target = host.viewer.documents.getPage(1,id)
      const scope = host.viewer.forDocument(id), stage = scope.get('stage')
      if (!target || stage.isMoving() || !(scope.get('selection') as SelectionHostCapability).isLoaded(target.ref)) return []
      const rect = el.getBoundingClientRect()
      const surface = el.querySelector('.note-crop') ?? host
      // Resuming the mobile reader can make text ready before its viewport is visible.
      return coords.flatMap(([x,y]) => {
        const point = stage.pageToViewport(1,{x,y})
        if (!point) return []
        const screen = {x:rect.left+point.x, y:rect.top+point.y}
        return surface.contains(document.elementFromPoint(screen.x,screen.y)) ? [screen] : []
      })
    }, [from,to])
    return points.length
  }).toBe(2)
  await page.mouse.move(points[0].x,points[0].y)
  await page.mouse.down()
  await page.mouse.move(points[1].x,points[1].y,{steps:12})
  await page.mouse.up()
  await expect(page.getByRole('toolbar',{name:'选区操作'})).toBeVisible()
}

export async function pdfAt(page: Page, physical: number) {
  await expect.poll(() => page.locator('.knowledge-pdf embedpdf-viewer').evaluate(el => {
    const viewer = (el as HTMLElement & {viewer?: Viewer}).viewer
    const active = viewer?.documents.getActive()
    return viewer && active?.status === 'ready' ? viewer.forDocument(active.id).get('stage').getCurrentPageIndex() + 1 : null
  })).toBe(physical)
}
