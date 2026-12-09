"use client";

import {useEffect,useRef,useState} from 'react';
import './face-verification.css';

export const faceOutcomes={same_face:'Same billboard face',different_faces:'Different faces',uncertain:'Unable to verify'} as const;
type Outcome=keyof typeof faceOutcomes;
type Face={
 id:number;name:string;vendor:string;district?:string;region?:string;lat?:number|string;lng?:number|string;
 direction?:string;width?:number;height?:number;projects:{name:string;current:boolean}[];
};
type Evidence={recordId:number;placementId:string;missingReason:string;faceLabel:string;photo:string};
type Task={
 id:number;status:'assigned'|'submitted'|'cancelled';records:Face[];instructions:string;outcome:Outcome|null;notes?:string;
 evidence?:Omit<Evidence,'photo'>[];
};
type Send=(path:string,init?:RequestInit)=>Promise<Response>;
const path='/api/app?action=face-verification-';
const browserFetch:Send=(...args)=>fetch(...args);
const normalId=(value:string)=>value.normalize('NFKC').toUpperCase().replace(/[^\p{L}\p{N}]/gu,'');
const coords=(record:Face)=>{
 const {lat,lng}=record;
 if(lat==null||lng==null||lat===''||lng==='')return '';
 const y=Number(lat),x=Number(lng);
 return Number.isFinite(y)&&Number.isFinite(x)&&Math.abs(y)<=90&&Math.abs(x)<=180?`${y},${x}`:'';
};

async function encodePhoto(file:File){
 if(file.size>25000000)throw Error('Choose an image under 25 MB, or retake the photo.');
 const url=URL.createObjectURL(file);
 try{
  const source=new Image();source.src=url;await source.decode();
  if(!source.naturalWidth||!source.naturalHeight)throw Error('The image could not be opened.');
  const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
  if(!ctx)throw Error('This device could not prepare the photo.');
  for(const max of [1600,1280,960,720]){
   const scale=Math.min(1,max/Math.max(source.naturalWidth,source.naturalHeight));
   canvas.width=Math.max(1,Math.round(source.naturalWidth*scale));canvas.height=Math.max(1,Math.round(source.naturalHeight*scale));
   ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(source,0,0,canvas.width,canvas.height);
   const data=canvas.toDataURL('image/jpeg',0.78);
   if(data.startsWith('data:image/jpeg;base64,')&&data.length<=1150000)return data;
  }
  throw Error('The photo is still too large. Retake it at a lower resolution.');
 }finally{URL.revokeObjectURL(url);}
}

function FaceForm({task,send,queue,onSaved}:{task:Task;send:Send;queue?:(data:unknown)=>Promise<void>;onSaved:(queued:boolean)=>void}){
 const [draft,setDraft]=useState<Evidence[]>(()=>task.records.map(row=>({recordId:row.id,placementId:'',missingReason:'',faceLabel:'',photo:''})));
 const [outcome,setOutcome]=useState<Outcome|''>(''),[notes,setNotes]=useState('');
 const [preparing,setPreparing]=useState<Set<number>>(new Set()),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const submission=useRef(crypto.randomUUID());
 function change(id:number,patch:Partial<Evidence>){setDraft(rows=>rows.map(row=>row.recordId===id?{...row,...patch}:row));}
 async function capture(file:File,id:number){
  setPreparing(prev=>new Set([...prev,id]));setError('');
  try{change(id,{photo:await encodePhoto(file)});}
  catch(e){setError(e instanceof Error?e.message:'The photo could not be opened. Try another photo.');}
  finally{setPreparing(prev=>new Set([...prev].filter(value=>value!==id)));}
 }
 async function submit(event:React.FormEvent){
  event.preventDefault();
  if(busy||preparing.size)return;
  setError('');
  if(!outcome||draft.some(item=>!item.photo||!item.faceLabel.trim()||(!normalId(item.placementId)&&!(outcome==='uncertain'&&item.missingReason.trim())))){
   setError('Choose a result and complete both faces. Include a separate photo and vendor placement ID for each; explain unavailable IDs.');return;
  }
  if(draft[0].photo===draft[1].photo){setError('Use a separate photo for each billboard record.');return;}
  if(outcome==='same_face'&&normalId(draft[0].placementId)!==normalId(draft[1].placementId)){setError('The placement IDs differ. If you cannot confirm the face, select Unable to verify.');return;}
  const data={id:task.id,outcome,notes,evidence:draft,submissionId:submission.current};
  setBusy(true);
  try{
   let response:Response;
   try{response=await send(path+'submit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});}
   catch(error){if(!queue)throw Error('No connection. Keep this form open and retry when you’re online.');await queue(data);onSaved(true);return;}
   const result=await response.json().catch(()=>({}));
   if(!response.ok)throw Error(result.error||'The report could not be submitted. Your photos are still in this form.');
   onSaved(false);
  }catch(e){setError(e instanceof Error?e.message:'The report was not saved. Try again.');}
  finally{setBusy(false);}
 }
 return <form className="fv-form" onSubmit={submit}>
  {task.instructions&&<p className="fv-notice"><strong>From the administrator</strong><br/>{task.instructions}</p>}
  <p>Photograph each billboard face from its approach. Include the board, its support or a fixed landmark. Record the vendor’s face-specific placement ID.</p>
  <label className="fv-outcome">Verification result<select required value={outcome} onChange={e=>setOutcome(e.currentTarget.value as Outcome)} disabled={busy}>
   <option value="">Choose a result</option>{Object.entries(faceOutcomes).map(([id,label])=><option key={id} value={id}>{label}</option>)}
  </select></label>
  <div className="fv-faces">{task.records.map((record,index)=>{
   const entry=draft[index],gps=coords(record);
   return <fieldset key={record.id} disabled={busy||preparing.has(record.id)}>
    <legend>Record {index===0?'A':'B'} · #{record.id}</legend>
    <h4>{record.name}</h4><p>{record.vendor||'Vendor not recorded'}{record.direction?` · Listed direction: ${record.direction}`:''}</p>
    <small>{record.projects.map((project)=>project.current?project.name:`${project.name} (previous link)`).join(' · ')}</small>
    {gps&&<a className="fv-direction" href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(gps)}`} target="_blank" rel="noreferrer">Directions to record #{record.id}</a>}
    <label>Face or approach observed<input required maxLength={120} value={entry.faceLabel} onChange={e=>change(record.id,{faceLabel:e.target.value})} placeholder="e.g. exit toward Arusha, left side of road"/></label>
    <label>Vendor placement ID<input required={outcome!=='uncertain'} maxLength={120} value={entry.placementId} onChange={e=>change(record.id,{placementId:e.target.value})}/></label>
    {outcome==='uncertain'&&!normalId(entry.placementId)&&<label>Why the placement ID is unavailable<input required maxLength={240} value={entry.missingReason} onChange={e=>change(record.id,{missingReason:e.target.value})}/></label>}
    <label>{entry.photo?'Replace face photo':'Take or upload face photo'}<input type="file" accept="image/*" capture="environment" onChange={e=>{const file=e.currentTarget.files?.[0];if(file)void capture(file,record.id);}}/></label>
    {preparing.has(record.id)&&<small role="status">Preparing image…</small>}
    {entry.photo&&<img className="fv-thumb" src={entry.photo} alt={`Prepared evidence for record #${record.id}`}/>}
   </fieldset>;
  })}</div>
  <label>{outcome==='different_faces'||outcome==='uncertain'?'Explain what differs or could not be verified':'Notes (optional)'}
   <textarea rows={3} required={outcome==='different_faces'||outcome==='uncertain'} maxLength={2000} value={notes} onChange={e=>setNotes(e.target.value)} disabled={busy}/>
  </label>
  {error&&<p role="alert" className="fv-notice fv-error">{error}</p>}
  <button className="fv-primary" disabled={busy||preparing.size>0} type="submit">{busy?'Sending evidence…':'Submit both faces for review'}</button>
 </form>;
}

export default function FaceVerificationWork({send=browserFetch,queue,refresh=0}:{send?:Send;queue?:(data:unknown)=>Promise<void>;refresh?:number}){
 const [tasks,setTasks]=useState<Task[]>([]),[busy,setBusy]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [selected,setSelected]=useState<number|null>(null),[revision,setRevision]=useState(0),[waiting,setWaiting]=useState<Set<number>>(new Set());
 useEffect(()=>{
  const controller=new AbortController();setBusy(true);setError('');
  send(path+'tasks',{signal:controller.signal}).then(async response=>{
   const data=await response.json();if(!response.ok)throw Error(data.error||'Could not load these face checks.');
   if(!controller.signal.aborted)setTasks(data.tasks||[]);
  }).catch(e=>{if(!controller.signal.aborted)setError(e.message||'Could not load these face checks.');})
   .finally(()=>{if(!controller.signal.aborted)setBusy(false);});
  return()=>controller.abort();
 },[send,refresh,revision]);
 return <section className="fv-work" aria-label="Assigned billboard face checks">
  <header><div><h2>Billboard face checks</h2><p>Verify which physical face each record refers to.</p></div>
   <button type="button" disabled={busy} onClick={()=>setRevision(v=>v+1)}>{busy?'Refreshing…':'Refresh'}</button></header>
  {notice&&<p className="fv-notice" role="status">{notice}</p>}
  {error&&<p className="fv-notice fv-error" role="alert">{error}</p>}
  {!busy&&!tasks.length&&!error&&<p>No face checks assigned to you.</p>}
  {tasks.map(task=>{
   const queued=waiting.has(task.id)&&task.status==='assigned';
   return <article className="fv-task" key={task.id}><div className="fv-task-title"><div><h3>{task.records[0]?.name||`Face check #${task.id}`}</h3>
    <small>#{task.records[0]?.id} and #{task.records[1]?.id} · {queued?'Saved on this device':task.status==='submitted'?'Submitted':'Assigned'}</small></div>
    {task.status==='assigned'&&!queued&&<button type="button" aria-expanded={selected===task.id} onClick={()=>setSelected(selected===task.id?null:task.id)}>{selected===task.id?'Close':'Open face check'}</button>}
   </div>
    {task.status==='submitted'&&task.outcome&&<p>{faceOutcomes[task.outcome]} · Sent to the administrator</p>}
    {selected===task.id&&task.status==='assigned'&&!queued&&<FaceForm task={task} send={send} queue={queue} onSaved={queued=>{
     if(queued)setWaiting(current=>new Set([...current,task.id]));
     else setTasks(rows=>rows.map(row=>row.id===task.id?{...row,status:'submitted'}:row));
     setNotice(queued?'Evidence saved to this device. Use Sync saved work when you are online.':'Both face photos and placement details were submitted for review.');
     setSelected(null);if(!queued)setRevision(v=>v+1);
    }}/>}
   </article>;
  })}
 </section>;
}
