export type ReferenceSource = {title:string; number?:number|null; url?:string|null; linkKind?:string|null; alternateUrls?:string[]}

export function referenceTitle({title,number}:ReferenceSource) {
  const printed = /^\s*\[(\d+)\]\s*/.exec(title)
  return printed && Number(printed[1]) === number ? title.slice(printed[0].length) : title
}
