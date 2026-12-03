import {expect, test} from '@playwright/test'
import {buildEvolutionTree} from '../src/reading/evolutionTree'
import {mappedEvolution, type Evolution} from '../src/reading/researchEvolutionData'
import type {SurveyEvidence,SurveyMap,SurveyNode,SurveyPaper} from '../src/reading/surveyMap'

function quote(text:string):SurveyEvidence {
  return {sectionId:'s',page:4,blockIndex:12,text,kind:'text'}
}
function entry(id:string,year:number|null,text:string):SurveyPaper {
  return {referenceId:id,title:id,number:7,year,evidence:quote(text)}
}
function node(id:string,parentId:string|null,label:string,papers:SurveyPaper[]):SurveyNode {
  return {id,parentId,label,papers,relation:'分类',origin:'author',evidence:[]}
}
const corpus:Evolution = {works:[],undatedCount:0,resourceCount:0}

test('概念首提年份只采用无争议的明确原文表述',()=>{
  const leaf=node('method',null,'Grounded Retrieval (§2.1)',[entry('paper',2020,'The approach was evaluated in 2020.')])
  const map:SurveyMap={title:'Retrieval survey',status:'ready',canRefine:false,mode:'extractive',figures:[],nodes:[leaf]}
  const start=()=>buildEvolutionTree(map,corpus).lanes[0].start
  for (const text of [
    'Grounded Retrieval was first proposed in 2018.',
    'Grounded Retrieval was first introduced by Smith et al. (2018).',
    'In 2018, Smith et al. first introduced Grounded Retrieval.',
  ]) {
    leaf.originEvidence=[quote(text)]
    expect(start()).toMatchObject({year:2018,basis:'proposal',source:{page:4}})
  }
  for (const text of [
    'Grounded Retrieval was evaluated using a benchmark first proposed in 2018.',
    'Grounded Retrieval was not first proposed in 2018.',
    'Grounded Retrieval was first proposed in 2018 or 2019.',
    'Grounded Retrieval was first proposed in 2018. Grounded Retrieval was first proposed in 2019.',
  ]) {
    leaf.originEvidence=[quote(text)]
    expect(start()).toMatchObject({year:2020,basis:'reference'})
  }
  leaf.label='证据检索'
  leaf.originEvidence=[quote('证据检索最早于2014年由张三提出。')]
  expect(start()).toMatchObject({year:2014,basis:'proposal'})
})

test('分支保留共同引用、直属论文与年份不详的工作，区分作者确认的里程碑',()=>{
  const joint=entry('shared',2017,'The seminal work [7] proposed calibrating confidence using independent predictions.')
  const onlyTitle=entry('unverified',null,'Example work [7]')
  const primary=entry('one-source',2021,'A taxonomy table with titles only.')
  primary.findings=[{label:'decomposes statements into atomic claims',title:'Paper',relation:'方法',section:'abstract',
    text:'We introduce a metric that decomposes statements into atomic claims for factual evaluation.',url:'https://example.org/paper'}]
  const map:SurveyMap={title:'Detection',status:'ready',canRefine:false,mode:'extractive',figures:[],nodes:[
    node('r',null,'Detection',[onlyTitle]), node('f','r','Factuality',[joint,primary]),
    node('d','f','Confidence',[joint]), node('t','r','Faithfulness',[joint])]}
  const data:Evolution={...corpus,undatedIds:['outside'],undatedCount:1,undatedWorks:[{
    id:'outside',title:'Unknown year reference',year:null,quote:'',page:null,sectionId:'s',sectionIds:['s'],blockIndex:null}]}
  const tree=buildEvolutionTree(map,data,'r')
  expect(tree.years).toEqual([2017,2021])
  expect(tree.lanes.map(l=>l.id)).toEqual(['f','t','r'])
  const factuality=tree.lanes[0]
  expect(factuality.milestones.map(p=>p.id)).toEqual(['shared','one-source'])
  expect(factuality.milestones[0]).toMatchObject({landmark:true,contributionSource:{page:4}})
  expect(factuality.milestones[1]).toMatchObject({landmark:false,contribution:'decomposes statements into atomic claims',primarySource:{url:'https://example.org/paper'}})
  expect(tree.lanes[1].milestones[0].id).toBe('shared')
  expect(tree.lanes[2].undated[0]).toMatchObject({id:'unverified',landmark:false,contribution:''})
  expect(tree.chronology.map(group=>[group.year,group.items.map(item=>item.point.id)])).toEqual([
    [2017,['shared']],[2021,['one-source']],[null,['unverified']],
  ])
  expect(buildEvolutionTree(map,data,':unassigned').lanes).toEqual([])
})

test('只用可从导图根节点到达的文献计算起点、年份和计数',()=>{
  const paper=entry('included',2023,'Our model learns to evaluate generated answers.')
  const undated=entry('no-date',null,'Undated reference.')
  const map:SurveyMap={title:'Detection',status:'ready',canRefine:false,mode:'extractive',figures:[],nodes:[
    node('root',null,'Detection',[paper,undated]),
    node('orphan','absent','Dangling branch',[entry('orphan-ref',1902,'Referenced in a detached node.')])]}
  const data:Evolution={works:[{id:'outside',title:'An unrelated work',sectionId:'s',sectionIds:['s'],
    year:1952,page:4,blockIndex:12,quote:'Cited elsewhere.'}],undatedWorks:[{id:'outside-undated',
    title:'Unrelated undated work',year:null,page:null,sectionId:'s',sectionIds:['s'],blockIndex:null,quote:null}],
    undatedIds:['outside-undated','dangling'],undatedCount:29,resourceCount:4}
  expect(mappedEvolution(data,map)).toMatchObject({
    works:[{id:'included',year:2023}],undatedCount:1,undatedIds:['no-date'],resourceCount:0,
  })
  const bare=buildEvolutionTree(map,corpus)
  expect(buildEvolutionTree(map,data)).toEqual(bare)
  expect(bare.years).toEqual([2023])
  expect(bare.rootStart).toMatchObject({basis:'reference',year:2023})
  expect(bare.lanes.map(lane=>lane.id)).toEqual(['root'])
  for (const unavailable of [undefined,{...map,status:'building' as const},{...map,nodes:[]}]) {
    expect(buildEvolutionTree(unavailable,data)).toMatchObject({lanes:[],chronology:[],years:[],rootStart:{year:null}})
    expect(mappedEvolution(data,unavailable)).toMatchObject({works:[],undatedCount:0,undatedWorks:[]})
  }
})

test('同年首次展示的文献覆盖多个分类，共同归属的论文只出现一次',()=>{
  const paper=(id:string)=>entry(id,2020,'[7] proposed a new test method for measuring factual accuracy.')
  const map:SurveyMap={title:'Detection',status:'ready',canRefine:false,mode:'extractive',figures:[],nodes:[
    node('f',null,'Factuality',[paper('a'),paper('b'),paper('shared')]),
    node('t',null,'Faithfulness',[paper('x'),paper('y'),paper('shared')])]}
  const [year]=buildEvolutionTree(map,corpus).chronology
  expect(year.year).toBe(2020)
  expect(year.items).toHaveLength(5)
  expect(new Set(year.items.slice(0,2).map(item=>item.lane.id))).toEqual(new Set(['f','t']))
  expect(year.items.filter(item=>item.point.id==='shared')).toHaveLength(1)
})
