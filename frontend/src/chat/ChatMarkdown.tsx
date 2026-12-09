import {Fragment, memo, type ReactNode} from 'react'
import {Lexer, type Token, type Tokens} from 'marked'
import {answerMarkdown} from './answerContent'

type Props={text:string; sourceCount:number; onSource:(number:number)=>void}

// Build React nodes from the allowed Markdown tokens. Model HTML stays literal
// and an image in a response never causes a request to a third-party server.
function ChatMarkdown({text,sourceCount,onSource}:Props) {
  function cited(value:string) {
    return value.split(/(\[\d+\])/g).map((part,i)=>{
      if (i%2===0) return part
      const n=Number(part.slice(1,-1))
      if (n<1 || n>sourceCount) return part
      return <button key={i} className="chat-citation" type="button" aria-label={'查看原文依据 '+n}
        onClick={()=>onSource(n)}>{part}</button>
    })
  }
  function render(tokens:Token[], depth=0, inLink=false):ReactNode {
    const children=(list:Token[]=[])=>render(list,depth+1,inLink)
    if (depth>24) return tokens.map(t=>t.raw).join('')
    return tokens.map((t,i)=>{
      switch (t.type) {
        case 'space': return null
        case 'hr': return <hr key={i}/>
        case 'br': return <br key={i}/>
        case 'strong': return <strong key={i}>{children(t.tokens)}</strong>
        case 'em': return <em key={i}>{children(t.tokens)}</em>
        case 'del': return <del key={i}>{children(t.tokens)}</del>
        case 'code': return <pre key={i}><code>{t.text}</code></pre>
        case 'codespan': return <code key={i}>{t.text}</code>
        case 'heading': {
          const Tag=t.depth===1 ? 'h4' : t.depth===2 ? 'h5' : 'h6'
          return <Tag key={i}>{children(t.tokens)}</Tag>
        }
        case 'blockquote': return <blockquote key={i}>{children(t.tokens)}</blockquote>
        case 'paragraph': return <p key={i}>{children(t.tokens)}</p>
        case 'list': {
          const Tag=t.ordered ? 'ol' : 'ul'
          return <Tag key={i} start={t.ordered ? Number(t.start) : undefined}>
            {t.items.map((item:Tokens.ListItem,j:number)=><li key={j}>{children(item.tokens)}</li>)}
          </Tag>
        }
        case 'table': return <div key={i} className="chat-table"><table>
          <thead><tr>{t.header.map((cell:Tokens.TableCell,j:number)=><th key={j}>{children(cell.tokens)}</th>)}</tr></thead>
          <tbody>{t.rows.map((row:Tokens.TableCell[],r:number)=><tr key={r}>
            {row.map((cell,j)=><td key={j}>{children(cell.tokens)}</td>)}
          </tr>)}</tbody>
        </table></div>
        case 'link': return !inLink && /^https?:\/\//i.test(t.href)
          ? <a key={i} href={t.href} target="_blank" rel="noopener noreferrer">{render(t.tokens??[],depth+1,true)}</a>
          : <Fragment key={i}>{children(t.tokens)}</Fragment>
        case 'image': case 'escape': return t.text
        case 'text': return <Fragment key={i}>{t.tokens ? children(t.tokens) : inLink ? t.text : cited(t.text)}</Fragment>
        default: return t.raw
      }
    })
  }
  let result:ReactNode
  try {
    result=render(Lexer.lex(answerMarkdown(text),{gfm:true,breaks:true}))
  } catch {
    result=<p className="chat-reply-text">{cited(text)}</p>
  }
  return <div className="chat-markdown">{result}</div>
}

export default memo(ChatMarkdown)
