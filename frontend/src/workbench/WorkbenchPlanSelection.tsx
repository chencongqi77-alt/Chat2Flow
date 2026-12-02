import { useState, type FormEvent } from 'react'
import { ArrowRight } from 'lucide-react'
import type { WorkbenchDirectoryPlan } from './types'
import './workbench-plans.css'

type Props = {
  plans: WorkbenchDirectoryPlan[]
  submitting: boolean
  error: string
  confirmPlan: (id: string) => Promise<void>
  reload: () => void
}

export default function WorkbenchPlanSelection({plans, submitting, error, confirmPlan, reload}: Props) {
  const [selected, setSelected] = useState(plans[0]?.id)
  const plan = plans.find(item => item.id === selected) ?? plans[0]

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (plan && !submitting) void confirmPlan(plan.id)
  }

  return <main className="ex-workbench-plan-page" aria-labelledby="workbench-plan-title">
    <div className="ex-workbench-plan-inner">
      <header className="ex-workbench-plan-intro">
        <h1 id="workbench-plan-title">选择目录方案</h1>
        <p>比较各方案的两级主题。确认后，知识地图会按所选目录生成。</p>
      </header>
      {plan ? <form className="ex-workbench-plan-form" onSubmit={submit} aria-busy={submitting}>
        <div className="ex-workbench-plan-grid">
          <fieldset className="ex-workbench-plan-options" disabled={submitting}>
            <legend>目录方案</legend>
            {plans.map(item => <label className="ex-workbench-plan-option" key={item.id}>
              <input type="radio" name="directoryPlan" value={item.id}
                checked={plan.id === item.id} onChange={() => setSelected(item.id)}/>
              <span>
                <strong>{item.label}</strong>
                <span>{item.description}</span>
                <small>{item.groups.length} 个一级主题 · {item.groups.reduce((count, group) => count + group.children.length, 0)} 个二级主题</small>
              </span>
            </label>)}
          </fieldset>
          <section className="ex-workbench-plan-preview" aria-labelledby="workbench-plan-preview-title">
            <header>
              <h2 id="workbench-plan-preview-title">{plan.label}</h2>
              <span>目录预览</span>
            </header>
            <ol key={plan.id}>
              {plan.groups.map(group => <li key={group.label}>
                <h3>{group.label}</h3>
                <p>{group.scope}</p>
                <ul>
                  {group.children.map(child => <li key={child.label}>
                    <h4>{child.label}</h4>
                    <p>{child.scope}</p>
                  </li>)}
                </ul>
              </li>)}
            </ol>
          </section>
        </div>
        <footer className="ex-workbench-plan-actions">
          {error && <p role="alert">{error}</p>}
          <button type="submit" disabled={submitting}>
            {submitting ? '正在确认…' : '确认方案并生成地图'}<ArrowRight size={17} aria-hidden="true"/>
          </button>
        </footer>
      </form> : <div className="ex-state" role="alert">
        <p>暂未收到目录方案。</p><button type="button" onClick={reload}>重新读取</button>
      </div>}
    </div>
  </main>
}
