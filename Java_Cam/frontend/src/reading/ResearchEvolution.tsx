import {useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties} from 'react'
import {ArrowLeft, ArrowRight, BookOpen, LocateFixed, X} from 'lucide-react'
import ReferenceLinks from './ReferenceLinks'
import type {ReferenceSource} from './reference'
import {getJson} from '../api'
import './research-evolution.css'

type Lane = {id:string; label:string; sectionIds:string[]}
type Work = ReferenceSource & {
  id:string; number:number|null; year:number; laneId:string; sectionId:string; sectionIds:string[]
  page:number|null; blockIndex:number|null; quote:string|null
}
type Evolution = {
  version:string; status:'local'|'labeling'|'ready'; lanes:Lane[]; works:Work[]
  undatedCount:number; resourceCount:number
}
type Props = {
  jobId:string
  onInspect:(id:string, sectionId?:string)=>void
  onLocate:(page:number, blockIndex?:number, sectionId?:string)=>void
}

function chartData(data:Evolution) {
  const rows = new Map(data.lanes.map(lane => [lane.id, {...lane, cells:new Map<number,Work[]>(), count:0}]))
  const counts = new Map<number,number>()
  for (const work of data.works) {
    const row = rows.get(work.laneId)
    if (!row) continue
    counts.set(work.year,(counts.get(work.year) ?? 0) + 1)
    const cell = row.cells.get(work.year)
    if (cell) cell.push(work)
    else row.cells.set(work.year, [work])
    row.count++
  }
  // A crowded year names the work cited across the most sections of this survey.
  for (const row of rows.values()) {
    for (const papers of row.cells.values()) papers.sort((a,b) => b.sectionIds.length - a.sectionIds.length)
  }
  const publishedYears = [...counts.keys()].sort((a,b) => a-b)
  const columns:{start:number; end:number; count:number}[] = []
  for (const year of publishedYears) {
    const previous = columns.at(-1)
    if (previous && year > previous.end + 1) {
      columns.push({start:previous.end + 1, end:year - 1, count:0})
    }
    columns.push({start:year, end:year, count:counts.get(year)!})
  }
  return {rows:[...rows.values()].filter(row => row.count), columns}
}

function AxisBreak() {
  return <svg className="evolution-axis-break" viewBox="0 0 30 12" aria-hidden="true" focusable="false">
    <path d="M0 6h10l3-5 4 10 3-5h10" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"/>
  </svg>
}

function nodeTitle(title:string) {
  // In titles such as “BERT: Pre-training …”, the authors supply the short name.
  const prefix = title.split(/[:：]/,1)[0].trim()
  return prefix.length <= 28 ? prefix : title
}

function WorkDetail({work,onInspect,onLocate}:Pick<Props,'onInspect'|'onLocate'> & {work:Work}) {
  const page = work.page
  return <div className="evolution-work">
    <div className="evolution-source"><ReferenceLinks reference={work}/></div>
    {work.quote && <blockquote>{work.quote}</blockquote>}
    <div className="evolution-actions">
      <button type="button" onClick={() => onInspect(work.id,work.sectionId)}>
        <BookOpen size={14} aria-hidden="true"/>查看引文证据
      </button>
      {page!=null && <button type="button" onClick={() => onLocate(page, work.blockIndex ?? undefined, work.sectionId)}>
        <LocateFixed size={14} aria-hidden="true"/>回到原文第 {page} 页
      </button>}
    </div>
  </div>
}

function Timeline({data,...props}:Props & {data:Evolution}) {
  const {rows,columns} = useMemo(() => chartData(data),[data])
  const [anchorId, setAnchorId] = useState('')
  const [openWork, setOpenWork] = useState('')
  const [edges, setEdges] = useState({first:true,last:false})
  const chart = useRef<HTMLDivElement>(null)
  const table = useRef<HTMLTableElement>(null)
  const origin = useRef<HTMLButtonElement|null>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const positioned = useRef(false)
  const selection = data.works.find(work => work.id===anchorId)
  const row = rows.find(item => item.id === selection?.laneId)
  const works = selection && row?.cells.get(selection.year)

  useLayoutEffect(() => {
    const viewport = chart.current
    const surface = table.current
    if (!viewport || !surface) return
    const measure = () => {
      const headings = surface.tHead?.rows[0].cells
      if (!positioned.current && headings?.[1] && viewport.clientWidth) {
        const visible = Math.max(1, Math.floor((viewport.clientWidth - headings[0].offsetWidth) / headings[1].offsetWidth))
        let best = 0, bestTotal = 0, total = 0
        // Prefer the most recent window in a tie. Earlier years stay reachable by year or by scrolling.
        columns.forEach((column,index) => {
          total += column.count
          if (index>=visible) total -= columns[index-visible].count
          if (index>=visible-1 && total>=bestTotal) {bestTotal=total; best=index-visible+1}
        })
        viewport.scrollLeft = headings[best+1].offsetLeft - headings[1].offsetLeft
        positioned.current = true
      }
      const first = viewport.scrollLeft < 1
      const last = viewport.scrollWidth - viewport.clientWidth - viewport.scrollLeft < 2
      setEdges(previous => previous.first === first && previous.last === last ? previous : {first,last})
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    observer.observe(surface)
    viewport.addEventListener('scroll', measure, {passive:true})
    return () => {observer.disconnect(); viewport.removeEventListener('scroll',measure)}
  }, [columns])

  useEffect(() => {
    if (anchorId) closeButton.current?.focus({preventScroll:true})
  }, [anchorId])

  function dismiss() {
    setAnchorId('')
    origin.current?.focus({preventScroll:true})
  }
  function step(direction:number) {
    const viewport = chart.current
    const labelWidth = table.current?.rows[0]?.cells[0]?.offsetWidth ?? 0
    if (viewport) viewport.scrollBy({left:direction * (viewport.clientWidth - labelWidth)})
  }
  function goToYear(index:number) {
    const heading = table.current?.tHead?.rows[0]?.cells[index + 1]
    const first = table.current?.tHead?.rows[0]?.cells[1]
    if (heading && first) chart.current?.scrollTo({left:heading.offsetLeft - first.offsetLeft})
  }

  if (!columns.length) return <p role="status" className="knowledge-empty">{data.undatedCount
    ? `这篇综述的 ${data.undatedCount} 篇引用文献缺少可核实的发表年份。`
    : '这篇综述暂无可展示的引用文献。'}</p>

  return <section className="research-evolution" aria-label="研究演进时间轴" onKeyDown={event => {
    if (selection && event.key==='Escape') {event.stopPropagation(); dismiss()}
  }}>
    <header className="evolution-header">
      <div><h2>研究演进</h2><p>{columns.length===1 ? columns[0].start : `${columns[0].start}–${columns.at(-1)!.end}`} · {data.works.length} 篇引用文献</p></div>
      {!(edges.first && edges.last) && <div className="evolution-year-tools">
        <select aria-label="跳至发表年份" value="" onChange={event => goToYear(Number(event.currentTarget.value))}>
          <option value="" disabled>跳至年份</option>
          {columns.map((column,index) => column.count > 0 && <option value={index} key={column.start}>{column.start}</option>)}
        </select>
        <button type="button" aria-label="查看更早年份" title="查看更早年份" disabled={edges.first} onClick={() => step(-1)}><ArrowLeft size={16}/></button>
        <button type="button" aria-label="查看更晚年份" title="查看更晚年份" disabled={edges.last} onClick={() => step(1)}><ArrowRight size={16}/></button>
      </div>}
    </header>
    <div ref={chart} className="evolution-viewport" role="region" aria-label="按技术主题和发表年份浏览论文" tabIndex={0}>
      <table ref={table} className="evolution-table" style={{'--year-count':columns.length} as CSSProperties}>
        <colgroup><col className="evolution-lane-col"/>{columns.map(column => <col key={column.start}/>)}</colgroup>
        <thead><tr><th scope="col">研究主题</th>{columns.map(({start,end}) => start===end
          ? <th key={start} scope="col">{start}</th>
          : <th key={start} scope="col" className="evolution-year-gap" title={`${start} 至 ${end} 年没有收录的文献`}>
              {start}~{end}
            </th>)}</tr></thead>
        <tbody>{rows.map(lane => <tr key={lane.id}>
          <th scope="row"><span>{lane.label}</span><small>{lane.count} 篇</small></th>
          {columns.map(({start:year,end}) => {
            if (year!==end) return <td key={year} className="evolution-year-gap"><AxisBreak/></td>
            const cell = lane.cells.get(year)
            const selected = selection?.laneId===lane.id && selection.year===year
            return <td key={year}>{cell && <button type="button" className="evolution-node"
              title={cell[0].title} aria-label={`${year} · ${lane.label} · ${cell[0].title}${cell.length>1 ? `等 ${cell.length} 篇` : ''}`}
              aria-expanded={selected} onClick={event => {
                if (selected) {dismiss(); return}
                origin.current=event.currentTarget
                setOpenWork(cell.length===1 ? cell[0].id : '')
                setAnchorId(cell[0].id)
              }}>
              <span className="evolution-tag"><span className="evolution-node-title">{nodeTitle(cell[0].title)}</span>
                {cell.length>1 && <small>+{cell.length-1}</small>}
              </span>
              <i aria-hidden="true"/>
            </button>}</td>
          })}
        </tr>)}</tbody>
      </table>
    </div>
    {(data.undatedCount>0 || data.status==='labeling') && <footer className="evolution-foot">
      {data.undatedCount>0 && <span>{data.undatedCount} 篇未标明年份</span>}
      {data.status==='labeling' && <span role="status">正在整理主题名称…</span>}
    </footer>}
    {selection && row && works && <section className="evolution-papers" aria-label="时间轴论文">
      <header><div><p>{selection.year} · {works.length} 篇引用文献</p><h3>{row.label}</h3></div>
        <button ref={closeButton} type="button" onClick={dismiss} aria-label="关闭论文清单"><X size={17}/></button></header>
      <ul>{works.map(work => <li key={work.id}>
        {works.length===1 ? <h4>{work.title}</h4> :
          <button type="button" className="evolution-paper-toggle" aria-expanded={openWork===work.id} onClick={() => setOpenWork(openWork===work.id ? '' : work.id)}>
            {work.title}<span aria-hidden="true">{openWork===work.id ? '−' : '+'}</span>
          </button>}
        {(works.length===1 || openWork===work.id) && <WorkDetail {...props} work={work}/>}
      </li>)}</ul>
    </section>}
  </section>
}

function EvolutionDocument(props:Props) {
  const [data,setData] = useState<Evolution>()
  const [error,setError] = useState('')
  const [attempt,setAttempt] = useState(0)
  useEffect(() => {
    const abort = new AbortController()
    let poll:number|undefined
    async function read() {
      try {
        const result = await getJson<Evolution>('/api/jobs/'+props.jobId+'/research-evolution',abort.signal)
        if (abort.signal.aborted) return
        setData(result)
        setError('')
        if (result.status==='labeling') poll=window.setTimeout(read,2000)
      } catch (cause) {
        if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : '无法读取研究演进')
      }
    }
    setError('')
    void read()
    return () => {abort.abort(); window.clearTimeout(poll)}
  },[props.jobId,attempt])
  return <>{error && <div className="evolution-error" role="alert">{error}<button type="button" onClick={() => setAttempt(n=>n+1)}>重试</button></div>}
    {data ? <Timeline {...props} data={data}/> : !error && <p className="knowledge-empty" role="status">正在读取研究演进…</p>}</>
}

export default function ResearchEvolution(props:Props) {
  return <EvolutionDocument key={props.jobId} {...props}/>
}
