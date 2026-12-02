import { Suspense, type ReactNode } from 'react'
import ExploreSplitters from './ExploreSplitters'
import { Directory, type DirectoryProps, type useExplorePanels } from './Shell'

type Props = {
  panels: ReturnType<typeof useExplorePanels>
  directory: Omit<DirectoryProps, 'expanded' | 'onToggle'>
  splitters?: boolean
  children: ReactNode
}

export default function ExploreLayout({panels, directory, splitters = true, children}: Props) {
  const {desktop, directoryOpen, setDirectoryOpen, sideOpen} = panels
  return <div className="ex-layout" data-side-collapsed={!sideOpen}>
    {!desktop && directoryOpen && <button className="ex-dir-backdrop" tabIndex={-1}
      aria-label={'关闭' + (directory.directoryLabel ?? '目录')} onClick={() => setDirectoryOpen(false)}/>}
    {(desktop || directoryOpen) && <Directory {...directory} expanded={directoryOpen}
      onToggle={() => setDirectoryOpen(!directoryOpen)}/>}
    <Suspense fallback={<p className="ex-state" role="status">正在打开视图…</p>}>
      {children}
      {desktop && splitters && <ExploreSplitters directoryOpen={directoryOpen} sideOpen={sideOpen}/>}
    </Suspense>
  </div>
}
