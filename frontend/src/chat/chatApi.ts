import {getJson, sessionPost} from '../api'

export const chatLimits = {text:4000, sections:4, images:2, imageBytes:2 * 1024 * 1024}
export const imageTypes = ['image/png','image/jpeg']
export const briefLabel = '生成简述'

export type ChatImageDraft = {name:string; mimeType:string; data:string}
export type ChatDraft = {text:string; sectionIds:string[]; skill:'brief'|null; images:ChatImageDraft[]}
export type ChatSummary = {id:string; title:string; createdAt:string; updatedAt:string}
export type ChatSource = {sectionId:string|null; sectionTitle:string; page:number|null; blockIndex:number|null; quote:string}
export type ChatMessage = {
  cursor:number; id:string; role:'user'|'assistant'; text:string; skill:ChatDraft['skill']; sectionIds:string[]
  images:{id:string; name:string; mimeType:string; url:string}[]
  sources:ChatSource[]; status:'queued'|'running'|'ready'|'failed'; error:string|null; createdAt:string
}
export type Chat = ChatSummary & {sourceCurrent:boolean; messages:ChatMessage[]; nextCursor:number; hasMore:boolean}

export const readChat = getJson

export function postChat(path:string, draft:ChatDraft, chatId:string|undefined, requestId:string, signal:AbortSignal, username:string) {
  const payload = {...draft, text:draft.text.trim(), chatId, requestId}
  return sessionPost<Chat>(path+'/messages?incremental=true',payload,signal,username)
}

export function hasPendingReply(chat?:Chat) {
  const status = chat?.messages.at(-1)?.status
  return status === 'queued' || status === 'running'
}
