export type Job = { id:string; title?:string; filename?:string; paper_id?:string; status:string; message?:string; has_reader:boolean; link_check?:{status:string; checked_at?:number} }
export type Section = { id:string; title:string; page:number|null; level:number; parent_id:string|null }
