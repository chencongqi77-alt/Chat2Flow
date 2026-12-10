import {ArrowUpRight} from 'lucide-react'

import {referenceTitle, type ReferenceSource} from './reference'

const publicationSites:Record<string,string> = {
  'aclanthology.org':'ACL Anthology', 'proceedings.neurips.cc':'NeurIPS 论文集', 'jmlr.org':'JMLR 论文页',
  'openai.com':'OpenAI 发布页', 'openreview.net':'OpenReview', 'semanticscholar.org':'Semantic Scholar',
  'pearson.com':'Pearson 图书页',
}

type SourceLink = {href:string; label:string}

function destinationKey(url:URL, site:string, doi:boolean, arxiv:boolean) {
  const path = url.pathname.replace(/\/$/, '')
  if (doi) return path.slice(1).toLowerCase()
  // Both archives register these identifiers as DOIs for their own landing pages.
  if (site === 'aclanthology.org' && /^\/(?:[A-Z]\d{2}-\d+|\d{4}\.[\w.-]+\.\d+)$/i.test(path)) {
    return '10.18653/v1/' + path.slice(1).toLowerCase()
  }
  if (arxiv) return '10.48550/arxiv.' + path.replace(/^\/(?:abs|html)\//i, '').toLowerCase()
  return site + (url.port ? ':' + url.port : '') + path + url.search
}

export function sourceLinks(reference:ReferenceSource) {
  const pages = new Map<string, SourceLink & {doi:boolean}>()
  let firstPdf:SourceLink|undefined
  for (const [index, raw] of [reference.url, ...(reference.alternateUrls ?? [])].entries()) {
    const kind = index === 0 ? reference.linkKind : undefined
    if (kind?.includes('search')) continue
    if (!raw || !/^https?:\/\//i.test(raw) || !URL.canParse(raw)) continue
    const url = new URL(raw)
    const site = url.hostname.replace(/^www\./, '')
    if (url.username || url.password || (kind !== 'resource' && url.pathname === '/') || /^\/search(?:[/.]|$)/i.test(url.pathname) ||
      site.startsWith('scholar.google.')) continue
    const doi = /^(?:dx\.)?doi\.org$/.test(site)
    if (doi && !/^\/10\.\d{4,9}\/.+/i.test(url.pathname)) continue
    const arxiv = /^(?:export\.)?arxiv\.org$/.test(site)
    if (arxiv && !/^\/(?:abs|pdf|html)\/(?:[a-z.-]+\/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?(?:\.pdf)?\/?$/i.test(url.pathname)) continue
    if ((kind === 'doi' && !doi) || (kind === 'arxiv' && !arxiv)) continue
    const pdf = /\.pdf\/?$/i.test(url.pathname) || /^\/doi\/(?:e?pdf|pdfdirect)\//i.test(url.pathname) ||
      (arxiv && url.pathname.startsWith('/pdf/')) ||
      (site === 'openreview.net' && url.pathname === '/pdf')
    if (pdf) {
      firstPdf ??= {href:url.href, label:'原文 PDF'}
      continue
    }
    const key = destinationKey(url, site, doi, arxiv)
    const previous = pages.get(key)
    if (previous && (!previous.doi || doi)) continue
    let label = publicationSites[site] ?? site
    if (kind === 'resource') label = '原文网址'
    else if (doi) label = 'DOI 论文页'
    else if (arxiv) label = 'arXiv 论文页'
    pages.set(key, {href:url.href, label, doi})
  }
  if (pages.size) return Array.from(pages.values()).slice(0, 2)
  if (firstPdf) return [firstPdf]
  const query = new URLSearchParams({q:referenceTitle(reference).trim()})
  return [{href:'https://scholar.google.com/scholar?' + query, label:'按题名检索'}]
}

export default function ReferenceLinks({reference}:{reference:ReferenceSource}) {
  return <>{sourceLinks(reference).map(({href,label}) =>
    <a key={href} href={href} target="_blank" rel="noreferrer">{label}<ArrowUpRight size={12} aria-hidden="true"/></a>
  )}</>
}
