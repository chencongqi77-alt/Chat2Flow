import type { Paper, Topic } from '../catalog'

export type DetailNode = Pick<Topic, 'id' | 'name' | 'name_zh'> & {
  children?: readonly unknown[]
  allPapers: readonly Paper[]
  directPapers: readonly Paper[]
}

export function showDetails(node: DetailNode, onClose?: () => void): (()=>void)|undefined
export function closeDetails(): void
