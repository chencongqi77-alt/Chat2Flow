import {strFromU8,strToU8,unzipSync,zipSync} from 'fflate'
import type {JSONContent} from '@tiptap/core'
import type {Token} from 'marked'
import {checkResponse,newRequestId} from '../../api'
import {clipsOf, colors, cropWidth, heading, paragraph, safeName, titleFor, type Clip, type Snapshot} from './notebook'

const tick=String.fromCharCode(96)
export const pdfFileName=(job:string,title:string)=>safeName(title.replace(/\.pdf$/i,''))+'-'+job.slice(0,8)+'.pdf'
function linkLabel(s:string){return s.replace(/\s+/g,' ').trim()}
function asDataUrl(b:Blob):Promise<string>{
  return new Promise((ok,fail)=>{const reader=new FileReader();reader.onload=()=>ok(String(reader.result));reader.onerror=fail;reader.readAsDataURL(b)})
}
export function markdown(snapshot:Snapshot, filename:string, packed:boolean,images:Map<string,string>){
  const doc=snapshot.body!.doc
  const inline=(n:JSONContent):string=>n.content?.map(serialize).join('')??''
  function parts(n:JSONContent){return (n.content||[]).map(serialize).join('\n\n')}
  function serialize(n:JSONContent):string{
    const a=n.attrs??{}
    switch(n.type){
      case 'doc':return parts(n)
      case 'heading':return '#'.repeat(a.level)+' '+inline(n)
      case 'text':{
        let text=n.text||''
        for(const m of n.marks||[]){
          const marker=({bold:'**',italic:'*',strike:'~~',code:tick} as Record<string,string>)[m.type]
          if(marker)text=marker+text+marker
          if(m.type==='underline')text='<u>'+text+'</u>'
        }
        return text
      }
      case 'hardBreak':return '  \n'
      case 'horizontalRule':return '---'
      case 'codeBlock':return tick.repeat(3)+(a.language||'')+'\n'+inline(n)+'\n'+tick.repeat(3)
      case 'blockquote':return parts(n).replace(/^/gm,'> ')
      case 'bulletList':case 'orderedList':return (n.content||[]).map((item,i)=>(n.type==='orderedList'?((a.start||1)+i)+'. ':'- ')+parts(item).replace(/\n/g,'\n  ')).join('\n')
      case 'excerpt':{
        const clip=a as Clip
        const source=clip.parts.map(p=>packed?'[['+filename+'#page='+p.page+'|第 '+p.page+' 页]]':'第 '+p.page+' 页').join('、')
        const image=images.get(clip.id)
        const quote=clip.area?(packed?'![['+image+']]':'![区域摘录]('+image+')'):'> '+clip.text.replace(/\n/g,'\n> ')
        // Plain Markdown stays readable. The comment allows a round trip on the same PDF.
        const metadata=encodeURIComponent(JSON.stringify({version:snapshot.documentVersion,...clip})).replace(/-/g,'%2D')
        return '<!--c2f:'+metadata+'-->\n'+quote+'\n\n^'+clip.id+'\n\n来源：'+source+'\n<!--/c2f-->'
      }
      default:return inline(n)
    }
  }
  const [first,...rest]=doc.content||[]
  const h=first?.type==='heading'&&first.attrs?.level===1?inline(first):''
  // Obsidian already displays the file name as the title. Keep punctuation for re-import.
  const text=parts({content:packed&&h?rest:doc.content})
  const title=packed&&h?'<!--c2f-title:'+encodeURIComponent(h).replace(/-/g,'%2D')+'-->\n\n':''
  return (packed?'原文：[['+filename+']]\n\n'+title:!h?'# '+filename.replace(/\.pdf$/i,'')+'\n\n':'')+text.trim()+'\n'
}

export async function exportNotebook(job:string,snapshot:Snapshot,fallback:string,packed:boolean,render?:(a:Clip)=>Promise<Blob>){
  if(!snapshot.body)throw new Error('尚未保存笔记')
  const doc=snapshot.body.doc,title=titleFor(doc,fallback),pdfName=pdfFileName(job,title)
  const files:Record<string,Uint8Array>={},images=new Map<string,string>()
  const areas=clipsOf(doc).filter(c=>c.area)
  let dispose:(()=>Promise<unknown>)|undefined
  try{
    if(packed||(!render&&areas.length)){
      const res=await fetch('/api/jobs/'+job+'/pdf',{cache:'no-store'})
      await checkResponse(res,'无法读取原始 PDF')
      const bytes=await res.arrayBuffer()
      if(crypto.subtle){
        const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('')
        if(digest!==snapshot.documentVersion)throw new Error('PDF 版本已经变化，无法使用新版原文导出旧笔记')
      }
      if(packed)files[pdfName]=new Uint8Array(bytes)
      if(!render&&areas.length){
        const {localEngine}=await import('@embedpdf/engine/portable')
        const engine=localEngine()
        dispose=()=>engine.destroy()
        const pdf=await engine.open({kind:'bytes',bytes:bytes.slice(0)})
        dispose=async()=>{try{await pdf.close()}finally{await engine.destroy()}}
        const {pages}=await pdf.pages.list()
        render=async a=>{
          const {page,boxes:[rect]}=a.parts[0]
          const img=await pdf.page(pages[page-1].ref).render.image({target:{kind:'rect',rect},viewport:{kind:'width',width:cropWidth(rect)},format:'png'})
          return img.blob()
        }
      }
    }
    for(const clip of areas){
      const png=await render!(clip)
      if(packed){
        const path=clip.id+'.png'
        files['assets/'+path]=new Uint8Array(await png.arrayBuffer())
        images.set(clip.id,path)
      }else images.set(clip.id,await asDataUrl(png))
    }
    const text=markdown(snapshot,pdfName,packed,images)
    files[title+'.md']=strToU8(text)
    const blob=packed?new Blob([new Uint8Array(zipSync(files,{level:0}))],{type:'application/zip'}):new Blob([text],{type:'text/markdown;charset=utf-8'})
    const anchor=document.createElement('a')
    anchor.href=URL.createObjectURL(blob);anchor.download=title+(packed?'.zip':'.md');anchor.click()
    setTimeout(()=>URL.revokeObjectURL(anchor.href),60000)
  }finally{await dispose?.()}
}

function checkedClip(value:string,version:string):Clip{
  const a=JSON.parse(decodeURIComponent(value))
  if(a.version!==version)throw new Error('摘录来自另一份 PDF，请选择原论文再导入')
  if(!/^ext-[a-z0-9-]{1,90}$/i.test(a.id)||typeof a.text!=='string'||typeof a.area!=='boolean'||
    !Object.hasOwn(colors,a.color)||!Array.isArray(a.parts)||!a.parts.length)throw new Error('摘录格式无效')
  const parts=a.parts.map((p:Clip['parts'][number])=>{
    if(!Number.isSafeInteger(p.page)||p.page<1||!Array.isArray(p.boxes)||!p.boxes.length)throw new Error('摘录缺少位置')
    const boxes=p.boxes.map(({x,y,width,height})=>{
      if(![x,y,width,height].every(v=>Number.isFinite(v)&&Math.abs(v)<100000)||width<=0||height<=0)throw new Error('摘录坐标无效')
      return {x,y,width,height}
    })
    return {page:p.page,boxes}
  })
  return {id:a.id,text:a.text,color:a.color,area:a.area,parts}
}
function inline(tokens:Token[],marks:JSONContent['marks']=[]):JSONContent[]{
  return tokens.flatMap((t):JSONContent[]=>{
    const type=({strong:'bold',em:'italic',del:'strike',codespan:'code'} as Record<string,string>)[t.type]
    if(t.type==='br')return [{type:'hardBreak'}]
    if(type&&'tokens' in t&&t.tokens)return inline(t.tokens,[...marks,{type}])
    const text=t.type==='codespan'||t.type==='escape'?t.text:t.raw
    return text?[{type:'text',text,marks:type?[...marks,{type}]:marks}]:[]
  })
}
export async function importNotebook(file:File,snapshot:Snapshot){
  if(!/\.(?:md|markdown|zip)$/i.test(file.name))throw new Error('请使用 Markdown 文件或 ZIP 压缩包')
  const {Lexer}=await import('marked')
  const archive=/\.zip$/i.test(file.name)
  if(file.size>(archive?160:16)*1024*1024)throw new Error('导入文件太大，请拆分后再试')
  let text='',name=file.name
  if(archive){
    let seen=false
    const files=unzipSync(new Uint8Array(await file.arrayBuffer()),{filter:f=>{
      if(!/\.md$/i.test(f.name)||f.name.startsWith('__MACOSX'))return false
      if(seen||f.originalSize>16*1024*1024)throw new Error('压缩包须包含一份不超过 16 MB 的 Markdown 笔记')
      seen=true;return true
    }})
    name=Object.keys(files)[0]
    if(!name)throw new Error('压缩包中没有 Markdown 笔记')
    text=strFromU8(files[name])
  }else text=await file.text()
  if(!text.trim())throw new Error('笔记为空')
  const previous=snapshot.body?.doc.content??[],content:JSONContent[]=[]
  const reserved=new Set(snapshot.body?clipsOf(snapshot.body.doc).map(a=>a.id):[])
  function lines(input:string){
    for(const item of Lexer.lex(input)){
      if(item.type==='space')continue
      if(item.type==='heading')content.push({...heading('',Math.min(item.depth,3)),content:inline(item.tokens??Lexer.lexInline(item.text))})
      else if(item.type==='paragraph')content.push({type:'paragraph',content:inline(item.tokens??Lexer.lexInline(item.text))})
      else if(item.type==='list')content.push({type:item.ordered?'orderedList':'bulletList',attrs:item.ordered?{start:item.start}:undefined,
        content:item.items.map((i:{text:string})=>({type:'listItem',content:[{type:'paragraph',content:inline(Lexer.lexInline(i.text))}]}))})
      else if(item.type==='blockquote')content.push({type:'blockquote',content:[paragraph(item.text)]})
      else if(item.type==='code')content.push({...paragraph(item.text),type:'codeBlock'})
      else if(item.type==='hr')content.push({type:'horizontalRule'})
      else content.push(paragraph(('text' in item?String(item.text):item.raw).trim()))
    }
  }
  text=text.replace(/\r\n/g,'\n').replace(/^原文：\[\[.+\.pdf\]\]\n+/,'')
  text=text.replace(/^<!--c2f-title:([^>]+)-->\n*/,(_,value)=>{content.push(heading(decodeURIComponent(value),1));return ''})
  let cursor=0
  for(const m of text.matchAll(/<!--c2f:([^>]+)-->[\s\S]*?<!--\/c2f-->/g)){
    lines(text.slice(cursor,m.index))
    const a=checkedClip(m[1],snapshot.documentVersion)
    if(reserved.has(a.id))a.id='ext-'+newRequestId().slice(0,12)
    reserved.add(a.id);content.push({type:'excerpt',attrs:a})
    cursor=m.index+m[0].length
  }
  lines(text.slice(cursor))
  if(!content.length)throw new Error('没有可导入的正文')
  if(content[0].type!=='heading'||content[0].attrs?.level!==1)content.unshift(heading(linkLabel(name.split('/').at(-1)!.replace(/\.(?:md|markdown)$/i,'')),1))
  if(previous.length)content[0].attrs={level:2}
  return {mode:snapshot.body?.mode??'cursor',highlights:snapshot.body?.highlights,doc:{type:'doc',content:[...previous,...content,paragraph()]}}
}
