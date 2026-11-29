"use client";
import {useState} from 'react';
import './workspace-pagination.css';

export function useWorkspacePage<T>(rows:T[],key:string,size=50){
 const [position,setPosition]=useState({key,page:1});
 const pages=Math.max(1,Math.ceil(rows.length/size));
 const page=Math.min(position.key===key?position.page:1,pages);
 const start=(page-1)*size;
 return {rows:rows.slice(start,start+size),page,pages,start,total:rows.length,setPage:(page:number)=>setPosition({page,key})};
}

export default function WorkspacePagination({label,range}:{label:string;range:ReturnType<typeof useWorkspacePage>}){
 if(range.pages<=1)return null;
 return <nav className="workspace-pagination" aria-label={label}>
  <span aria-live="polite">{range.start+1}–{range.start+range.rows.length} of {range.total}</span>
  <button type="button" disabled={range.page<=1} onClick={()=>range.setPage(range.page-1)}>Previous</button>
  <span>Page {range.page} / {range.pages}</span>
  <button type="button" disabled={range.page>=range.pages} onClick={()=>range.setPage(range.page+1)}>Next</button>
 </nav>;
}
