import { useLayoutEffect, useRef, useState } from 'react'
import { BookOpen, BookOpenCheck, CircleHelp, ListChecks, Scan, TextCursorInput, ZoomIn } from 'lucide-react'
import { colorOf, navigate, topicUrl, type Taxonomy } from './data'
import BubbleMap from './BubbleMap'
import SidePanel, { type SidePanelControls } from './SidePanel'

type AtlasMapProps = SidePanelControls & {
  taxonomy: Taxonomy
  activeId: string | null
  onHighlight: (id: string | null) => void
  loadDomain: () => Promise<unknown>
}

const guideSections = [
  {
    id: 'llm-generation', title: '一句话是怎样生成的？', icon: TextCursorInput,
    text: '模型把输入拆成词元。一个词元可以是一个字、一个词或词的一部分。生成回答时，模型根据已有上下文估计各个候选词元的概率，选出一个添在末尾，再用更新后的上下文继续预测。',
  },
  {
    id: 'llm-instruction', title: '模型怎样学会遵循指令？', icon: ListChecks,
    text: '在预训练中，模型通过预测文本学习语言和知识。之后，研究者可以用指令与回答的示范继续训练，并利用人们对不同回答的偏好调整模型。要求它把论文写成摘要或整理成对照表，就是在利用这种能力。',
  },
  {
    id: 'llm-verification', title: '怎样核对模型给出的结论？', icon: BookOpenCheck,
    text: '回答流畅也可能引错数字或文献。比如比较两种方法的准确率时，可以把论文表格交给模型，要求它列出数据集、指标和表号，再回到原表逐项核对。来自不同测试集的两个分数，单凭高低还判断不了哪种方法更好。',
  },
]

export default function AtlasMap({taxonomy, activeId, onHighlight, loadDomain, ...side}: AtlasMapProps) {
  const {topics} = taxonomy
  const [zoomed, setZoomed] = useState(false)
  const canvas = useRef<HTMLDivElement>(null)
  const pendingSection = useRef<string | null>(null)
  const [entering, setEntering] = useState<{id: string; href: string} | null>(null)
  const highlightedId = entering?.id ?? activeId
  const selected = topics.find(topic => topic.id === highlightedId)
  const hasBubbles = topics.some(topic => topic.paperCount > 0)

  useLayoutEffect(() => {
    const view = canvas.current
    if (zoomed && view) view.scrollTo((view.scrollWidth - view.clientWidth) / 2, (view.scrollHeight - view.clientHeight) / 2)
  }, [zoomed])

  useLayoutEffect(() => {
    if (!side.sideOpen || !pendingSection.current) return
    const heading = document.getElementById(pendingSection.current)
    pendingSection.current = null
    heading?.focus({preventScroll:true})
    heading?.scrollIntoView({block:'start'})
  }, [side.sideOpen])

  function openGuideSection(id: string) {
    pendingSection.current = id
    side.onToggleSide()
  }

  function enterDomain(id: string) {
    if (entering?.id !== id) return
    setEntering(null)
    if (entering.href === location.href) navigate(topicUrl(id))
    else onHighlight(null)
  }

  function activate(id: string) {
    if (entering) return
    void loadDomain().catch(() => { /* The route loader handles the import on navigation. */ })
    setEntering({id, href: location.href})
    onHighlight(id)
  }

  return <div className="ex-workspace">
    <main className="ex-main-pane ex-map-card" aria-labelledby="global-map-title">
      <header className="ex-title"><h1 id="global-map-title">全局知识地图</h1></header>
      <section className="ex-map-section" aria-label="全局气泡地图">
        <div className="ex-caption"><h2>主题分布</h2><span><CircleHelp size={14}/>气泡面积代表馆藏篇数
          {hasBubbles && <button className="ex-map-zoom" aria-label={zoomed ? '适应地图' : '放大地图'} title={zoomed ? '适应地图' : '放大地图'} aria-pressed={zoomed} onClick={() => setZoomed(value => !value)}>{zoomed ? <Scan size={16}/> : <ZoomIn size={16}/>}</button>}
        </span></div>
        {hasBubbles ? <div ref={canvas} className={'ex-map' + (zoomed ? ' is-zoomed' : '')}>
          <BubbleMap topics={topics} activeId={highlightedId} focusId={entering?.id ?? null} onHighlight={onHighlight}
            onActivate={activate} onFocusComplete={enterDomain}/>
        </div> : <p className="ex-state">馆藏暂无可绘制的主题。</p>}
        <div className="ex-map-foot" aria-live="polite">{selected ? <><i style={{background: colorOf(selected, topics)}}/>{selected.nameZh} · {selected.children.length} 个子主题 · {selected.paperCount} 篇综述</> : '各主题独立计数，同一篇综述可以归属多个主题。'}</div>
      </section>
    </main>
    <SidePanel {...side} className="ex-llm-guide" title="认识大语言模型" icon={BookOpen}
      railAction={guideSections.map(({id, title, icon: Icon}) =>
        <button type="button" key={id} aria-controls={id} aria-label={title} title={title} onClick={() => openGuideSection(id)}>
          <Icon size={17} aria-hidden="true"/>
        </button>)}>
      <p className="ex-guide-lead">大语言模型（LLM）从大量文本中学习语言规律。给它同一篇论文，它既能为研究者提炼实验结论，也能为初学者解释一个术语。</p>
      {guideSections.map(({id, title, text}) => <section key={id}>
        <h3 id={id} tabIndex={-1}>{title}</h3>
        <p>{text}</p>
      </section>)}
    </SidePanel>
  </div>
}
