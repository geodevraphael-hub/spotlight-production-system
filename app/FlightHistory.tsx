"use client";
import {useEffect,useState} from 'react';

const instant=new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Nairobi',dateStyle:'medium',timeStyle:'short'});
const day=new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Nairobi',dateStyle:'medium'});
function format(value:unknown,formatting=day){const date=Number(value);return date>0&&Number.isFinite(date)?formatting.format(date):'Not recorded';}
const label=(value:string)=>({expired:'Expired · awaiting deflighting',flighted:'Flighted',deflighted:'Deflighted',unflighted:'Unflighted'}[value]||value||'Not recorded');

export default function FlightHistory({inventoryId,projectId}:{inventoryId:number;projectId:number}){
 const [data,setData]=useState<any>(null),[error,setError]=useState(''),[revision,setRevision]=useState(0);
 useEffect(()=>{
  const controller=new AbortController();setData(null);setError('');
  fetch(`/api/app?action=billboard-flight-history&inventoryId=${inventoryId}&projectId=${projectId}`,{signal:controller.signal})
   .then(async response=>{const body=await response.json();if(!response.ok)throw Error(body.error||'History could not be loaded.');return body;})
   .then(body=>{if(!controller.signal.aborted)setData(body);})
   .catch(failure=>{if(!controller.signal.aborted)setError(failure.message);});
  return()=>controller.abort();
 },[inventoryId,projectId,revision]);
 return <section className="studio-flight-history"><h3>Billboard flight history</h3><p>Dates use East Africa Time. Only projects you can access are shown.</p>
  {error?<p role="alert">{error} <button className="text-button" onClick={()=>setRevision(v=>v+1)}>Retry</button></p>:!data?<p role="status">Loading flight history…</p>:<>
   {data.activeElsewhere&&<p className="studio-occupied-label">Active on another project.</p>}
   <h4>Project schedules</h4>
   {data.schedules.length?<ul>{data.schedules.map((row:any,index:number)=><li key={index}><strong>{row.project}</strong><span>{label(row.status)}</span><small>Flight start: {format(row.startAt)} · Scheduled expiry: {format(row.endAt)}</small></li>)}</ul>:<p>No flight schedules recorded.</p>}
   {data.archivedSchedules?.length>0&&<><h4>Schedules retained from merges</h4><ul>{data.archivedSchedules.map((row:any,index:number)=><li key={index}><strong>{row.project}</strong><span>{label(row.status)} · originally record #{row.recordId}</span><small>Flight start: {format(row.startAt)} · Scheduled expiry: {format(row.endAt)}</small></li>)}</ul></>}
   <h4>Latest status changes</h4>
   {data.changes.length?<ul>{data.changes.map((row:any,index:number)=><li key={index}><strong>{row.project}</strong><span>{label(row.previousStatus)} → {label(row.status)}</span><small>Recorded {format(row.recordedAt,instant)}{row.status==='flighted'?` · Flight start: ${format(row.startAt)} · Scheduled expiry: ${format(row.endAt)}`:''}</small></li>)}</ul>:<p>No audited flight changes recorded.</p>}
  </>}
 </section>;
}
