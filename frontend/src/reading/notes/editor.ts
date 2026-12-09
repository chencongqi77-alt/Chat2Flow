import {Editor,Extension,Mark,Node,type JSONContent} from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import {Plugin,TextSelection} from '@tiptap/pm/state'
import {Decoration,DecorationSet} from '@tiptap/pm/view'
import {colors,crop,paragraph,type Clip,type Mode,type PdfHost} from './notebook'
import type {Section} from '../types'

const Wiki=Extension.create({
  name:'wiki',
  addProseMirrorPlugins:()=>[new Plugin({props:{decorations(state){
    const marks:Decoration[]=[]
    state.doc.descendants((node,pos)=>{
      if(node.isText)for(const m of node.text!.matchAll(/\[\[([^\]\n]+)\]\]/g)){
        const start=pos+m.index
        marks.push(Decoration.inline(start,start+m[0].length,{class:'note-wiki',title:'按住 Ctrl 点击打开关联笔记','data-wiki':m[1]}))
      }
    })
    return DecorationSet.create(state.doc,marks)
  }}})]
})

const AnswerSource=Mark.create({
  name:'answerSource',inclusive:false,
  addAttributes:()=>({page:{default:null},block:{default:null}}),
  addGlobalAttributes:()=>[{types:['heading'],attributes:{answerId:{
    default:null,keepOnSplit:false,renderHTML:attrs=>attrs.answerId?{'data-answer':attrs.answerId}:{},
  }}}],
  renderHTML:({mark})=>['a',{class:'note-answer-source',href:'#page='+Number(mark.attrs.page),
    'data-page':mark.attrs.page,'data-block':mark.attrs.block},0],
})

type Actions={
  onUpdate:(editor:Editor)=>void;state:(editor:Editor)=>void;goto:(clip:Clip,index:number)=>void
  source:(page:number,block?:number)=>void
  edit:(a:Clip,rect:DOMRect)=>void;wiki:(name:string)=>void
}
function excerpt(host:PdfHost,actions:Actions){
  const images=new Map<string,Promise<Blob>>()
  return Node.create({
    name:'excerpt',group:'block',atom:true,selectable:true,
    addAttributes:()=>({id:{default:''},text:{default:''},parts:{default:[]},area:{default:false},color:{default:'yellow'}}),
    renderHTML:({node})=>['blockquote',{},node.attrs.text||'区域摘录'],
    addNodeView:()=>({node})=>{
      const a=node.attrs as Clip
      const box=document.createElement('figure'),foot=document.createElement('figcaption')
      box.className='note-excerpt';box.contentEditable='false'
      box.dataset.id=a.id;box.dataset.color=a.color
      const tone=colors[a.color]??colors.yellow
      box.style.setProperty('--ink',tone[1]);box.style.setProperty('--paper',tone[2])
      let url='',disposed=false
      if(a.area){
        const img=document.createElement('img')
        img.alt='正在读取区域摘录…';box.append(img)
        if(!images.has(a.id))images.set(a.id,crop(host,a))
        images.get(a.id)!.then(blob=>{
          if(!disposed){url=URL.createObjectURL(blob);img.src=url;img.alt='第 '+a.parts[0].page+' 页区域摘录'}
        }).catch(()=>{img.alt='无法读取区域，点击返回原文';images.delete(a.id)})
      }else{
        const text=document.createElement('blockquote')
        text.textContent=a.text;box.append(text)
      }
      for(const [i,p] of a.parts.entries()){
        const b=document.createElement('button');b.type='button';b.textContent='↗ 第 '+p.page+' 页'
        b.title='定位原文';b.onclick=()=>actions.goto(a,i);foot.append(b)
      }
      const edit=document.createElement('button')
      edit.className='note-change';edit.type='button';edit.title='更改颜色或管理摘录'
      edit.setAttribute('aria-label',tone[0]+'摘录，修改颜色或管理')
      edit.onclick=()=>actions.edit(a,edit.getBoundingClientRect())
      foot.append(edit);box.append(foot)
      box.onmousedown=e=>e.preventDefault()
      box.onclick=e=>{if(!(e.target as Element).closest('button'))actions.goto(a,0)}
      return {dom:box,stopEvent:()=>true,ignoreMutation:()=>true,destroy(){disposed=true;if(url)URL.revokeObjectURL(url)}}
    }
  })
}

export function makeEditor(element:HTMLElement,content:JSONContent,host:PdfHost,actions:Actions){
  return new Editor({
    element,content,injectCSS:false,
    extensions:[StarterKit.configure({link:false,heading:{levels:[1,2,3]}}),Wiki,AnswerSource,excerpt(host,actions)],
    editorProps:{attributes:{class:'note-prose',role:'textbox','aria-label':'编辑阅读笔记',spellcheck:'false'},
      handleDOMEvents:{click:(_,e)=>{
        const link=(e.target as Element).closest<HTMLElement>('.note-answer-source')
        if(!link)return false
        e.preventDefault()
        actions.source(Number(link.dataset.page),link.dataset.block==null?undefined:Number(link.dataset.block))
        return true
      },mousedown:(_,e)=>{
        const wiki=(e.target as Element).closest<HTMLElement>('[data-wiki]')?.dataset.wiki
        if(!wiki||!(e.ctrlKey||e.metaKey))return false
        e.preventDefault();actions.wiki(wiki.split('|')[0]);return true
      }}},
    onUpdate:({editor})=>actions.onUpdate(editor),
    onSelectionUpdate:({editor})=>actions.state(editor),
    onFocus:({editor})=>actions.state(editor)
  })
}
export function insertClip(ed:Editor,a:Clip,comment:boolean,mode:Mode,sections:Section[]){
  const {doc,selection}=ed.state,tr=ed.state.tr
  let pos=doc.content.size,to=pos
  if(mode==='chapter'){
    const chapter=sections.slice().reverse().find(v=>v.level===1&&v.page&&v.page<=a.parts[0].page)
    let found=false
    doc.forEach((n,p)=>{
      if(n.type.name!=='heading')return
      if(found&&pos===doc.content.size)pos=p
      if(chapter&&n.textContent.trim()===chapter.title.trim())found=true
    })
    to=pos
  }else if(mode==='cursor'){
    const p=selection.$from
    if(p.depth===1&&p.parent.type.name==='paragraph'){
      if(!p.parent.content.size){pos=p.before(1);to=p.after(1)}
      else if(!p.parentOffset)pos=to=p.before(1)
      else if(p.parentOffset===p.parent.content.size)pos=to=p.after(1)
      else {tr.split(p.pos);pos=to=p.pos+1}
    }else if(p.depth&&(p.pos>1||p.parent.type.name!=='heading'))pos=to=p.after(1)
  }
  if(pos===tr.doc.content.size&&tr.doc.lastChild?.type.name==='paragraph'&&!tr.doc.lastChild.content.size)pos-=tr.doc.lastChild.nodeSize
  const block=ed.schema.nodeFromJSON({type:'excerpt',attrs:a})
  const extra=comment||tr.doc.resolve(to).nodeAfter?.type.name!=='paragraph'
  tr.replaceWith(pos,to,extra?[block,ed.schema.nodeFromJSON(paragraph())]:[block])
  tr.setSelection(TextSelection.near(tr.doc.resolve(pos+block.nodeSize+1)))
  ed.view.dispatch(tr)
}
export function findClip(ed:Editor,id:string){
  let result:number|undefined
  ed.state.doc.descendants((n,p)=>{if(n.type.name==='excerpt'&&n.attrs.id===id)result=p})
  return result
}
