export type Job = { id:string; title?:string; filename?:string; paper_id?:string; status:string; has_pdf?:boolean; parser?:string; stage?:string; message?:string; has_reader:boolean; link_check?:{status:string; checked_at?:number; next_check_at?:number} }
export type Section = { id:string; title:string; page:number|null; level:number; parent_id:string|null }
