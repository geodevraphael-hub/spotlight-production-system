"use client";
import {useEffect,useRef,useState} from 'react';
import {faceOutcomes} from '../shared/FaceVerificationWork';
import '../shared/face-verification.css';

const base='/api/app?action=face-verification-';
const format=new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Africa/Nairobi'});
async function request(url:string,init?:RequestInit){
 const response=await fetch(base+url,init),data=await response.json().catch(()=>null);
 if(!response.ok||!data)throw Error(data?.error||'The field assignment could not be loaded. Try again.');
 return data;
}
export default function FaceVerificationAdmin({leftId,rightId}:{leftId:number;rightId:number}){
 const [data,setData]=useState<any>(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false);
 const [person,setPerson]=useState(''),[instructions,setInstructions]=useState(''),[notice,setNotice]=useState(''),[error,setError]=useState('');
 const [revision,setRevision]=useState(0);
 const requestId=useRef('');
 useEffect(()=>{
  const controller=new AbortController();setLoading(true);
  request(`admin&leftId=${leftId}&rightId=${rightId}`,{signal:controller.signal})
   .then(value=>{if(!controller.signal.aborted)setData(value);})
   .catch(e=>{if(!controller.signal.aborted)setError(e.message);})
   .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[leftId,rightId,revision]);
 async function perform(action:string,payload:any,message:string){
  setBusy(true);setError('');setNotice('');
  try{
   await request(action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
   setNotice(message);setRevision(v=>v+1);requestId.current='';setPerson('');setInstructions('');
  }catch(e:any){setError(e.message);}
  finally{setBusy(false);}
 }
 if(data?.eligible===false&&!data.tasks.length)return null;
 const active=data?.tasks?.find((row:any)=>row.status==='assigned');
 return <section className="fv-admin" aria-label="Field verification" aria-busy={loading||busy}>
  <header><div><h3>Field verification</h3><p>Ask a field user to identify both faces. The result is evidence for review; it never approves or merges the pair.</p></div>
   <button type="button" disabled={loading||busy} onClick={()=>{setError('');setRevision(v=>v+1);}}>Refresh</button></header>
  {error&&<p role="alert" className="fv-notice fv-error">{error}</p>}
  {notice&&<p role="status" className="fv-notice">{notice}</p>}
  {loading&&!data&&<p role="status">Checking assignment options…</p>}
  {data?.eligible===false&&data.tasks.length>0&&<p>New assignments are not available for this pair.</p>}
  {data?.eligible&&!active&&!data.users.length&&<p>No field users are available. Add one in Settings → Users.</p>}
  {data?.eligible&&!active&&data.users.length>0&&<form className="fv-assign" onSubmit={event=>{
   event.preventDefault();if(!person||busy||loading)return;
   requestId.current||=crypto.randomUUID();
   void perform('assign',{leftId,rightId,assignedTo:Number(person),instructions,requestId:requestId.current},'Assigned. The task is available to the selected field user.');
  }}>
   <label>Assign to<select required value={person} onChange={e=>{setPerson(e.target.value);requestId.current='';}} disabled={busy}>
    <option value="">Choose field user</option>{data.users.map((account:any)=><option key={account.id} value={account.id}>{account.name} · {account.email}</option>)}
   </select></label>
   <label>What to verify (optional)<textarea rows={2} maxLength={600} value={instructions} placeholder="e.g. Confirm which face is the airport exit." disabled={busy} onChange={e=>{setInstructions(e.target.value);requestId.current='';}}/></label>
   <button className="fv-primary" type="submit" disabled={busy||loading||!person}>{busy?'Assigning…':'Assign face check'}</button>
  </form>}
  {data?.tasks?.map((task:any)=><article key={task.id} className="fv-admin-task">
   <div className="fv-task-title"><div><strong>{task.assignee||`Field user #${task.assignedTo}`}</strong> · <span>{task.status==='assigned'?'Awaiting evidence':task.status==='submitted'?'Evidence received':'Cancelled'}</span>
    <p><small>Assigned {format.format(task.assignedAt)} EAT{task.submittedAt?` · Submitted ${format.format(task.submittedAt)} EAT`:''}</small></p></div>
    {task.status==='assigned'&&data.eligible&&<button type="button" disabled={busy||loading} onClick={()=>{if(window.confirm('Cancel this open field check? You can then assign the pair to someone else.'))void perform('cancel',{id:task.id},'Open field assignment cancelled.');}}>Cancel assignment</button>}
   </div>
   {task.instructions&&<p>{task.instructions}</p>}
   {task.status==='submitted'&&<><p><strong>{faceOutcomes[task.outcome as keyof typeof faceOutcomes]}</strong>{task.notes?` · ${task.notes}`:''}</p>
    <div className="fv-admin-evidence">{task.evidence.map((e:any)=>{
     const url=`${base}photo&id=${task.id}&recordId=${e.recordId}`;
     return <article key={e.recordId}><h4>Record #{e.recordId}</h4><p>Approach: {e.faceLabel}</p>
      <p>Vendor placement ID: <strong>{e.placementId||'Unavailable'}</strong>{e.missingReason?` · ${e.missingReason}`:''}</p>
      <a href={url} target="_blank" rel="noreferrer" aria-label={`Open evidence photo for record #${e.recordId}`}><img loading="lazy" decoding="async" alt={`Field photo for record #${e.recordId}`} src={url}/></a>
     </article>;
    })}</div>
   </>}
  </article>)}
 </section>;
}
