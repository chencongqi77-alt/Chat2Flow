import {useCallback, useMemo, useState} from 'react'
import type {Node, OnNodesChange, XYPosition} from '@xyflow/react'

export const nodeDragThreshold = 4

// Bibliography IDs identify works. Layout positions belong to each occurrence in a branch.
export function paperNodeKey(parentId:string, referenceId:string) {
  return JSON.stringify([parentId,referenceId])
}

export function useNodeOffsets() {
  const [offsets,setOffsets] = useState(() => new Map<string,XYPosition>())
  const move = useCallback((updates:ReadonlyMap<string,XYPosition>) => {
    setOffsets(previous => {
      const next = new Map(previous)
      for (const [id,point] of updates) next.set(id,point)
      return next
    })
  },[])
  const resetPositions = useCallback(() => setOffsets(new Map()),[])
  return {offsets,move,resetPositions}
}

const nodeId = (node:Node) => node.id

/** Apply manual displacements on top of the current automatic layout, in diagram coordinates. */
export function useDraggableNodes<T extends Node>(layout:T[], keyOf:(node:T)=>string = nodeId) {
  const {offsets,move,resetPositions} = useNodeOffsets()
  const byId = useMemo(() => new Map(layout.map(node => [node.id,node])),[layout])
  const nodes = useMemo(() => layout.map(node => {
    const delta = offsets.get(keyOf(node))
    return delta ? {...node, position:{x:node.position.x+delta.x, y:node.position.y+delta.y}} : node
  }),[layout,keyOf,offsets])
  const onNodesChange:OnNodesChange<T> = useCallback(changes => {
    const updates = new Map<string,XYPosition>()
    for (const change of changes) {
      if (change.type!=='position' || !change.position) continue
      const node = byId.get(change.id)
      if (node) updates.set(keyOf(node),{x:change.position.x-node.position.x, y:change.position.y-node.position.y})
    }
    if (updates.size) move(updates)
  },[byId,keyOf,move])
  return {nodes,onNodesChange,resetPositions}
}
