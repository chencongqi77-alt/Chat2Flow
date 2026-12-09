import type {JSONContent} from '@tiptap/core'
import {Lexer, type Token, type Tokens} from 'marked'
import {heading,paragraph} from './notebook'

function inline(tokens:Token[],marks:JSONContent['marks']=[]):JSONContent[]{
  return tokens.flatMap((t):JSONContent[]=>{
    const type=({strong:'bold',em:'italic',del:'strike',codespan:'code'} as Record<string,string>)[t.type]
    if(t.type==='br')return [{type:'hardBreak'}]
    if(type&&'tokens' in t&&t.tokens)return inline(t.tokens,[...marks,{type}])
    const text=t.type==='codespan'||t.type==='escape'?t.text:t.raw
    return text?[{type:'text',text,marks:type?[...marks,{type}]:marks}]:[]
  })
}

// Both imported notes and AI answers must use the editor's actual node types.
export function markdownBlocks(input:string,source:'import'|'answer'):JSONContent[]{
  const content:JSONContent[]=[]
  const headingOffset=source==='answer'?2:0
  for(const item of Lexer.lex(input)){
    if(item.type==='space')continue
    if(item.type==='heading')content.push({...heading('',Math.min(item.depth+headingOffset,3)),content:inline(item.tokens??Lexer.lexInline(item.text))})
    else if(item.type==='paragraph')content.push({type:'paragraph',content:inline(item.tokens??Lexer.lexInline(item.text))})
    else if(item.type==='list')content.push({type:item.ordered?'orderedList':'bulletList',attrs:item.ordered?{start:item.start}:undefined,
      content:item.items.map((i:Tokens.ListItem)=>({type:'listItem',content:[{type:'paragraph',content:inline(Lexer.lexInline(i.text))}]}))})
    else if(item.type==='blockquote')content.push({type:'blockquote',content:[{type:'paragraph',content:inline(Lexer.lexInline(item.text))}]})
    else if(item.type==='code')content.push({...paragraph(item.text),type:'codeBlock'})
    else if(item.type==='hr')content.push({type:'horizontalRule'})
    else if(item.type==='table'&&source==='answer'&&item.rows.length){
      // The notebook has no table extension. Keep column names with each value.
      for(const row of item.rows as Tokens.TableCell[][])content.push({type:'paragraph',content:row.flatMap((cell,i)=>[
        ...(i?[{type:'hardBreak'}]:[]),...inline(item.header[i].tokens,[{type:'bold'}]),
        {type:'text',text:'　'},...inline(cell.tokens),
      ])})
    }
    else content.push(paragraph(('text' in item?String(item.text):item.raw).trim()))
  }
  return content
}
