import {getJson} from '../api'
import {platformUser} from '../account/session'
import type {Taxonomy} from './data'

// Only this authenticated public catalog response is shared. A failed read is retryable.
let cached:{user:string;path:string;until:number;result:Promise<Taxonomy>}|undefined
export function readTaxonomy(path:string):Promise<Taxonomy> {
  const user=platformUser()
  if (cached?.user===user && cached.path===path && cached.until>Date.now()) return cached.result
  const result=getJson<Taxonomy>(path)
  cached={user,path,result,until:Date.now()+30_000}
  void result.catch(()=>{if (cached?.result===result) cached=undefined})
  return result
}
