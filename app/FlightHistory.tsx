"use client";
import {useEffect,useState} from 'react';

const instant=new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Nairobi',dateStyle:'medium',timeStyle:'short'});
const day=new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Nairobi',dateStyle:'medium'});
function format(value:unknown,formatting=day){const date=Number(value);return date>0&&Number.isFinite(date)?formatting.format(date):'Not recorded';}
const label=(value:string)=>({expired:'Expired · awaiting deflighting',flighted:'Flighted',deflighted:'Deflighted',unflighted:'Unflighted'}[value]||value||'Not recorded');
const month=new Intl.DateTimeFormat('en-GB',{timeZone:'UTC',month:'long',year:'numeric'});
const calendar=new Intl.DateTimeFormat('en-GB',{timeZone:'UTC',dateStyle:'medium'});
function calendarLabel(value:string|null){
 if(!value)return 'Not recorded';
 return (value.length===7?month:calendar).format(new Date(`${value.length===7?value+'-01':value}T00:00:00Z`));
}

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
   {data.projectTimeline?.length>0&&<>
    <h4>Project timeline</h4>
    <p>Campaign dates are separate from this billboard’s recorded flights.</p>
    <ul>{data.projectTimeline.map((row:any)=><li key={row.id} className={row.phase==='in-production'&&row.linked?'studio-timeline-current':undefined}>
     <div className="studio-timeline-heading"><strong>{row.name}</strong>
      {row.phase==='in-production'&&row.linked?<span className="studio-timeline-phase">In production</span>
       :!row.linked||row.id===data.latestProjectId?<span className="studio-timeline-phase studio-timeline-neutral">{row.linked?'Latest linked project':'Former project link'}</span>:null}
     </div>
     {row.startsOn||row.endsOn?<small>{row.phase==='historical'?'Campaign flighting':'Campaign start'}: {calendarLabel(row.startsOn)}{row.startsOn?.length===7?' (day not recorded)':''}
      {' · '}{row.phase==='historical'?'Campaign deflighting':'Campaign end'}: {calendarLabel(row.endsOn)}</small>
      :<small>{row.phase==='in-production'?'Campaign is ongoing.':'Campaign dates not recorded.'}</small>}
     {row.flightStatus&&<small>Billboard status: {label(row.flightStatus)}</small>}
    </li>)}</ul>
   </>}
   <h4>Recorded billboard schedules</h4>
   {data.schedules.length?<ul>{data.schedules.map((row:any,index:number)=><li key={index}><strong>{row.project}</strong><span>{label(row.status)}</span><small>Flight start: {format(row.startAt)} · Scheduled expiry: {format(row.endAt)}</small></li>)}</ul>:<p>No flight schedules recorded.</p>}
   {data.archivedSchedules?.length>0&&<><h4>Schedules retained from merges</h4><ul>{data.archivedSchedules.map((row:any,index:number)=><li key={index}><strong>{row.project}</strong><span>{label(row.status)} · originally record #{row.recordId}</span><small>Flight start: {format(row.startAt)} · Scheduled expiry: {format(row.endAt)}</small></li>)}</ul></>}
   <h4>Latest status changes</h4>
   {data.changes.length?<ul>{data.changes.map((row:any,index:number)=><li key={index}><strong>{row.project}</strong><span>{label(row.previousStatus)} → {label(row.status)}</span><small>Recorded {format(row.recordedAt,instant)}{row.status==='flighted'?` · Flight start: ${format(row.startAt)} · Scheduled expiry: ${format(row.endAt)}`:''}</small></li>)}</ul>:<p>No audited flight changes recorded.</p>}
  </>}
 </section>;
}
