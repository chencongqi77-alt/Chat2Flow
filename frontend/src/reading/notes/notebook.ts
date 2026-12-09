import type {JSONContent} from '@tiptap/core'
import type {Viewer} from '@embedpdf/viewer-react'
import {getJson, sessionPost} from '../../api'
import {platformUser} from '../../account/session'
import type {ArchitectureSelection} from '../ArchitecturePanel'

export const colors = {
  yellow: ['黄色','#e9b02c','#fff8df','#ffe078'],
  green: ['绿色','#47a57c','#eaf7f1','#85dfac'],
  blue: ['蓝色','#5694e2','#eef5ff','#8cbdfb'],
  rose: ['粉色','#dd758e','#fff0f3','#fa9faf'],
  purple: ['紫色','#9974d6','#f5efff','#c2a1f9'],
} as const
export type Color=keyof typeof colors
export type Part={page:number;boxes:Rect[]}
export type Rect={x:number;y:number;width:number;height:number}
export type Clip={id:string;parts:Part[];text:string;area:boolean;color:Color}
export type PdfHost={viewer:Viewer;id:string;surface:HTMLElement}
export type Mode='cursor'|'end'|'chapter'
export type Body={doc:JSONContent;mode:Mode;highlights?:Clip[]}
export type AnswerEntry={key:string;blocks:JSONContent[]}
export type NoteProgress=Record<string,'saving'|'saved'|'failed'>
export type NoteEntry=ArchitectureSelection|AnswerEntry
export type Snapshot={documentVersion:string;revision:number;body:Body|null}
export type NoteItem={job:string;title:string;outgoing:string;updated:number;version:string}
export const indexPath='/api/reading-records/notebooks'
const path=(job:string)=>'/api/reading-records/'+job+'/notebook'
export const loadNote=(job:string,signal?:AbortSignal)=>getJson<Snapshot>(path(job),signal)
export const noteUrl=(job:string,block='')=>'/reader.html?'+new URLSearchParams({job,notes:'1',from:'/?account=1',...(block?{block}:{})})
export function plain(n:JSONContent):string{return n.text??n.content?.map(plain).join('')??''}
export function titleFor(doc:JSONContent,fallback:string){
  const first=doc.content?.[0]
  const title=first?.type==='heading'&&first.attrs?.level===1?plain(first):fallback
  return safeName(title||fallback)
}
export function safeName(value:string){
  return value.replace(/[<>:"/\\|?*#^%[\]\x00-\x1f]/g,' ').replace(/\s+/g,' ').trim().slice(0,118).replace(/[. ]+$/,'')||'阅读笔记'
}
export function linksOf(doc:JSONContent){
  const all=(doc.content||[]).map(plain).join('\n')
  return [...new Set(Array.from(all.matchAll(/\[\[([^\]\n]+)\]\]/g),m=>m[1].split('|')[0].trim().slice(0,255)))]
}
export const saveNote=(job:string,snapshot:Snapshot,body:Body,fallback:string,user=platformUser())=>
  sessionPost<{revision:number}>(path(job),{documentVersion:snapshot.documentVersion,revision:snapshot.revision,
    title:titleFor(body.doc,fallback),links:linksOf(body.doc),body},undefined,user)
export const paragraph=(text=''):JSONContent=>text?{type:'paragraph',content:[{type:'text',text}]}:{type:'paragraph'}
export const heading=(text:string,level=2):JSONContent=>({...paragraph(text),type:'heading',attrs:{level}})
export const blank=(title:string):Body=>({mode:'cursor',doc:{type:'doc',content:[heading(title,1),paragraph()]}})
export function clipsOf(doc:JSONContent):Clip[]{
  if(doc.type==='excerpt')return [doc.attrs as Clip]
  return doc.content?.flatMap(clipsOf)??[]
}
export function cropWidth(r:Rect){return Math.max(1,Math.min(2000,Math.round(r.width*3.5),Math.round(2400*r.width/r.height)))}
export async function crop(host:PdfHost,a:Clip){
  const part=a.parts[0],rect=part.boxes[0]
  const image=await host.viewer.forDocument(host.id).get('render').renderPage(part.page-1,{rect,width:cropWidth(rect),format:'png'})
  return image.blob()
}
