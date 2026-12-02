import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { BookOpen, BookOpenCheck, ListChecks, TextCursorInput } from 'lucide-react'
import SidePanel, { type SidePanelControls } from './SidePanel'

export type AtlasGuideSection = {id: string; title: string; text: string}

type Props = SidePanelControls & {
  title: string
  intro: string
  sections: AtlasGuideSection[]
  children?: ReactNode
}

const sectionIcons = [TextCursorInput, ListChecks, BookOpenCheck]

export default function AtlasGuide({sideOpen, onToggleSide, title, intro, sections, children}: Props) {
  const pendingSection = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (!sideOpen || !pendingSection.current) return
    const heading = document.getElementById(pendingSection.current)
    pendingSection.current = null
    heading?.focus({preventScroll: true})
    heading?.scrollIntoView({block: 'start'})
  }, [sideOpen])

  function openGuideSection(id: string) {
    pendingSection.current = id
    onToggleSide()
  }

  return <SidePanel sideOpen={sideOpen} onToggleSide={onToggleSide} className="ex-llm-guide" title={title} icon={BookOpen}
    railAction={sections.map(({id, title}, index) => {
      const Icon = sectionIcons[index] ?? BookOpen
      return <button type="button" key={id} aria-controls={id} aria-label={title} title={title} onClick={() => openGuideSection(id)}>
        <Icon size={17} aria-hidden="true"/>
      </button>
    })}>
    <p className="ex-guide-lead">{intro}</p>
    {sections.map(({id, title, text}) => <section key={id}>
      <h3 id={id} tabIndex={-1}>{title}</h3>
      <p>{text}</p>
    </section>)}
    {children}
  </SidePanel>
}
