import type {Page} from './authenticated'
import type {SurveyEvidence} from '../src/reading/surveyMap'

export type ReadingNote={text:string;sources:SurveyEvidence[]}

export function mockArchitectureNotes(page:Page,job:string,bySelection:Record<string,ReadingNote>) {
  return page.route('**/api/jobs/'+job+'/architecture-reading*',route=>{
    const params=new URL(route.request().url()).searchParams
    const key=params.get('paper') || params.get('concept') || ''
    const note=bySelection[key]
    return route.fulfill({json:note ? {status:'ready',...note,version:key || 'overview'} :
      {status:'unavailable',reason:'no-evidence',retryable:false}})
  })
}
