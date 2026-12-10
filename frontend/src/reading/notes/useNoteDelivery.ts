import {useCallback, useEffect, useState} from 'react'
import type {NoteEntry, NoteProgress} from './notebook'

export function useNoteDelivery() {
  const [noteEntry,setNoteEntry]=useState<NoteEntry|null>(null)
  const [noteProgress,setNoteProgress]=useState<NoteProgress>({})
  function reflectSavedAnswers(keys:string[]){
    setNoteProgress(prev=>{
      const saved=Object.keys(prev).filter(k=>k.startsWith('chat-')&&prev[k]==='saved')
      if(keys.length===saved.length&&keys.every(k=>prev[k]==='saved'))return prev
      const next={...prev}
      for(const key of saved)delete next[key]
      for(const key of keys)if(key.startsWith('chat-'))next[key]='saved'
      return next
    })
  }
  const entryConsumed=useCallback((entry:NoteEntry,ok:boolean)=>{
    setNoteProgress(values=>({...values,[entry.key]:ok?'saved':'failed'}))
    setNoteEntry(current=>current===entry?null:current)
  },[])
  useEffect(()=>{if(!noteEntry)return;const t=setTimeout(()=>entryConsumed(noteEntry,false),30000);return ()=>clearTimeout(t)},[noteEntry,entryConsumed])
  function queueNote(entry:NoteEntry) {
    if (noteEntry) return false
    setNoteEntry(entry)
    setNoteProgress(values=>({...values,[entry.key]:'saving'}))
    return true
  }
  return {noteEntry,noteProgress,reflectSavedAnswers,entryConsumed,queueNote}
}
