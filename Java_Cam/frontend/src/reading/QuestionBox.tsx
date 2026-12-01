import {useState, type FormEvent} from 'react'
import {sessionPost} from '../api'
import './question-box.css'

type Answer = {
  status:'answered'|'no-match'
  source:string
  evidence:{page:number;section:string;text:string}[]
}

export default function QuestionBox({jobId, onLocate}:{jobId:string; onLocate:(page:number)=>void}) {
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState<Answer | null>(null)
  const [asking, setAsking] = useState(false)
  const [questionError, setQuestionError] = useState('')

  async function ask(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const query = question.trim()
    if (!query || asking) return
    setAsking(true)
    setQuestionError('')
    setAnswer(null)
    try {
      const body = await sessionPost<Answer>('/api/jobs/' + encodeURIComponent(jobId) + '/questions', {question:query})
      if (!body || !['answered','no-match'].includes(body.status) || !Array.isArray(body.evidence)) {
        throw new Error('未能读取原文证据，请重试。')
      }
      setAnswer(body)
    } catch (error) {
      setQuestionError(error instanceof Error ? error.message : '未能检索这篇综述。')
    } finally {
      setAsking(false)
    }
  }

  return <section className="knowledge-questions">
    <form className="reading-tool-form" onSubmit={ask}>
      <label>关于这篇论文的问题
        <textarea rows={3} disabled={asking} value={question} maxLength={500} required onChange={event => {
          setQuestion(event.target.value)
          setAnswer(null)
          setQuestionError('')
        }}/>
      </label>
      <button type="submit" disabled={asking || !question.trim()}>{asking ? '正在检索…' : '查找原文证据'}</button>
    </form>
    {asking && <p className="knowledge-question-hint" role="status">正在检查索引，首次处理可能需要稍候。</p>}
    {questionError && <p className="knowledge-question-error" role="alert">{questionError}</p>}
    {answer && <div className="knowledge-question-answer" aria-live="polite">
      {answer.status === 'no-match' ? <p>未找到对应原文。试试论文中的专有名词或使用原文语言提问。</p> : <>
        <p>{answer.source} · 原文摘录</p>
        <ol aria-label="问答原文证据">
          {answer.evidence.map((item,index) => <li key={item.page + '/' + index}>
            {item.section && <small>相关目录项 · {item.section}</small>}
            <blockquote>{item.text}</blockquote>
            <button type="button" className="knowledge-question-link" onClick={() => onLocate(item.page)}>查看 PDF 第 {item.page} 页</button>
          </li>)}
        </ol>
      </>}
    </div>}
  </section>
}
