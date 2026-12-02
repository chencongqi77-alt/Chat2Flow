import { useEffect, useRef, useState } from 'react'
import { platformUser } from '../account/session'
import { ApiError, getJson, sessionPost } from '../api'
import { useApi } from '../useApi'
import { PERSONAL_WORKBENCHES_API, type PersonalWorkbenchDetail, type WorkbenchOrganization } from './types'

type PendingOrganization = Extract<WorkbenchOrganization, 'queued' | 'running'>
const pollInterval = 2500

function inProgress(organization?: WorkbenchOrganization): organization is PendingOrganization {
  return organization === 'queued' || organization === 'running'
}

export default function usePersonalWorkbench(id: string) {
  const path = PERSONAL_WORKBENCHES_API + '/' + encodeURIComponent(id)
  const initial = useApi<PersonalWorkbenchDetail>(path)
  const [snapshot, setSnapshot] = useState<PersonalWorkbenchDetail>()
  const [accepted, setAccepted] = useState<PendingOrganization>()
  const [submitting, setSubmitting] = useState(false)
  const [actionError, setActionError] = useState('')
  const request = useRef<AbortController | null>(null)
  const initialData = initial.data
  const data = snapshot ?? initialData
  const organization = accepted ?? data?.organization
  const pending = inProgress(organization)
  const {retry} = initial

  useEffect(() => () => request.current?.abort(), [])

  useEffect(() => {
    if (!pending) return
    const controller = new AbortController()
    const {signal} = controller
    let timer = window.setTimeout(refresh, pollInterval)

    async function refresh() {
      try {
        const next = await getJson<PersonalWorkbenchDetail>(path, signal)
        if (signal.aborted) return
        setActionError('')
        if (!inProgress(next.organization)) {
          setSnapshot(next)
          setAccepted(undefined)
          return
        }
        if (next.selectedPlanId) {
          setSnapshot(previous => {
            const current = previous ?? initialData
            if (current?.selectedPlanId === next.selectedPlanId) return previous
            return {...(current ?? next), selectedPlanId:next.selectedPlanId, plans:undefined}
          })
        }
        setAccepted(next.organization)
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof ApiError && error.status === 404) {
          setSnapshot(undefined)
          setAccepted(undefined)
          retry()
          return
        }
        setActionError('暂时无法读取整理进度，正在重试。')
      }
      timer = window.setTimeout(refresh, pollInterval)
    }

    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [path, pending, retry, initialData])

  async function submitPreparation(action: 'organize' | 'plan', payload: Record<string, string>) {
    if (request.current || pending) return
    const controller = new AbortController()
    request.current = controller
    setSubmitting(true)
    setActionError('')
    try {
      const next = await sessionPost<{organization: WorkbenchOrganization}>(path + '/' + action, payload, controller.signal, platformUser())
      if (controller.signal.aborted) return
      if (inProgress(next.organization)) {
        if (action === 'plan' && data) {
          setSnapshot({...data, organization:next.organization, selectedPlanId:payload.planId, plans:undefined})
        }
        setAccepted(next.organization)
      } else {
        const current = await getJson<PersonalWorkbenchDetail>(path, controller.signal)
        if (!controller.signal.aborted) setSnapshot(current)
      }
    } catch (error) {
      if (!controller.signal.aborted && action === 'plan' && error instanceof ApiError && error.status === 409) {
        const current = await getJson<PersonalWorkbenchDetail>(path, controller.signal).catch(() => undefined)
        if (!controller.signal.aborted && current) {
          setSnapshot(current)
          if (current.organization !== 'awaiting_selection') return
        }
      }
      if (!controller.signal.aborted) {
        setActionError(error instanceof Error ? error.message : '暂时无法提交，请重试。')
      }
    } finally {
      request.current = null
      if (!controller.signal.aborted) setSubmitting(false)
    }
  }

  return {
    ...initial, data, organization, actionError, submitting,
    reload: () => {
      setSnapshot(undefined)
      setAccepted(undefined)
      setActionError('')
      retry()
    },
    retryPreparation: () => submitPreparation('organize', {}),
    confirmPlan: (planId: string) => submitPreparation('plan', {planId}),
  }
}
