// Run against a built frontend. Only the loopback static server and in-memory fixtures are used.
import {chromium} from '@playwright/test'
import {createServer} from 'node:http'
import {readFile, writeFile} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {extname, resolve, sep} from 'node:path'
import {fileURLToPath} from 'node:url'

const [distArg, output, cycles = '12'] = process.argv.slice(2)
if (!distArg || !output) throw new Error('Usage: node benchmarks/reader.mjs DIST RESULT.json [cycles]')
const dist = resolve(distArg)
const data = fileURLToPath(new URL('../../data/SurveyLibrary/', import.meta.url))
const paper = '2604.15951v2'
const json = name => JSON.parse(execFileSync('python3', ['-c',
  'import sys, zipfile; sys.stdout.buffer.write(zipfile.ZipFile(sys.argv[1]).read(sys.argv[2]))',
  resolve(data,'demo-readings',paper+'.zip'),name], {maxBuffer:8*1024*1024}))
const job = {...json('job.json'), has_pdf:true, has_reader:true}
const map = json('demo/survey-map.json')
const notes = json('demo/evolution-notes.json')
const overview = json('demo/architecture.json')['[null,null]']
const pdf = await readFile(resolve(data,'papers',paper+'.pdf'))
const types = {'.js':'text/javascript','.css':'text/css','.html':'text/html','.wasm':'application/wasm'}
const server = createServer(async (req,res) => {
  const pathname = new URL(req.url,'http://localhost').pathname
  let path = resolve(dist,'.'+pathname)
  if (!path.startsWith(dist+sep)) {res.writeHead(404).end(); return}
  let bytes
  try {bytes = await readFile(path)} catch {
    if (pathname !== '/reader.html') {res.writeHead(404).end(); return}
    path = resolve(dist,'index.html')
    bytes = await readFile(path)
  }
  res.writeHead(200,{'Content-Type':types[extname(path)] ?? 'application/octet-stream'}).end(bytes)
})
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve))
const browser = await chromium.launch()
try {
  const page = await browser.newPage({viewport:{width:1360,height:900},locale:'zh-CN'})
  await page.addInitScript(()=>{
    window.pdfElements=new WeakSet()
    window.pdfMounts=0
    document.addEventListener('click',event=>{
      if(event.target.closest?.('.knowledge-tabs button')) window.switchStarted=performance.now()
    },{capture:true})
  })
  const client = await page.context().newCDPSession(page)
  const requests = {}, errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/api/**',async route=>{
    const pathname = new URL(route.request().url()).pathname
    const endpoint = pathname.split('/').at(-1)
    requests[endpoint] = (requests[endpoint] ?? 0)+1
    if (endpoint==='pdf') return route.fulfill({contentType:'application/pdf',body:pdf})
    if (endpoint==='reading-history') return route.fulfill({status:204})
    const fixtures = {session:{username:'benchmark',csrf:'local'}, [job.id]:job,
      outline:{pages:30,sections:[]}, 'reading-citations':{blocks:[],sections:{},references:{}},
      'survey-map':map, 'research-evolution':{works:[],undatedCount:0,resourceCount:0},
      'evolution-notes':notes, 'architecture-reading':overview}
    if (!Object.hasOwn(fixtures,endpoint)) {errors.push(pathname); return route.abort()}
    return route.fulfill({json:fixtures[endpoint]})
  })
  const ready = selector => page.waitForFunction(selector=>{
    let visible
    if (selector) visible=document.querySelector(selector)
    else {
      const el=document.querySelector('.knowledge-pdf embedpdf-viewer')
      if (el?.viewer?.documents.getActive()?.status==='ready' &&
          [...(el.shadowRoot?.querySelectorAll('img[src^="blob:"]') ?? [])].some(img=>img.complete && img.naturalWidth>80)) {
        visible=el
        if (!window.pdfElements.has(el)) {
          window.pdfElements.add(el)
          window.pdfMounts++
        }
      }
    }
    if (visible?.checkVisibility({visibilityProperty:true}) && visible.getBoundingClientRect().height>0) {
      return {ms:performance.now()-(window.switchStarted ?? 0)}
    }
    return false
  },selector,{polling:'raf'}).then(async handle=>{
    try {return (await handle.jsonValue()).ms} finally {await handle.dispose()}
  })
  await page.goto('http://127.0.0.1:'+server.address().port+'/reader.html?job='+job.id)
  await ready(null)
  const samples=[]
  for (let i=0; i<Number(cycles); i++) {
    for (const [tab,selector] of [['综述导图','.citation-roadmap, [aria-label="综述导图"]'],['研究演进','.research-evolution'],['原文阅读',null]]) {
      await page.getByRole('navigation',{name:'阅读视图'}).getByRole('button',{name:tab}).click()
      const elapsed=await ready(selector)
      samples.push({cycle:i+1,tab,ms:Math.round(elapsed*10)/10})
    }
    await client.send('HeapProfiler.collectGarbage')
    const heap=await client.send('Runtime.getHeapUsage')
    samples.at(-1).mainHeapBytes=heap.usedSize
  }
  if(errors.length) throw new Error(JSON.stringify(errors))
  const result={browser:browser.version(),node:process.version,viewport:[1360,900],paper,pdfBytes:pdf.length,
    mode:'offline-demo',cycles:Number(cycles),concurrency:1,pdfMounts:await page.evaluate(()=>window.pdfMounts),
    requests,samples}
  await writeFile(output,JSON.stringify(result,null,2)+'\n')
} finally {await browser.close();server.close()}
