"use client";
import {useEffect,useRef,useState} from 'react';
import {ChevronDown,MapPin,RefreshCw,Search} from 'lucide-react';
import FaceVerificationAdmin from './FaceVerificationAdmin';
import './register-audit.css';

const levels={conflict:'Registration conflict',strong:'Strong match',review:'Needs review'};
const decisions={pending:'Pending',approved:'Approved',dismissed:'Dismissed',merged:'Merged'};
const types:Record<string,string>={'large-format':'Large format','digital-screen':'Digital screen','lamp-post':'Lamp post','fabricated-banner':'Fabricated banner'};
const statuses:Record<string,string>={flighted:'Flighted',unflighted:'Unflighted',expired:'Expired',deflighted:'Deflighted'};
const n=(value:number)=>value.toLocaleString('en-GB');
const dateTime=new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Nairobi',dateStyle:'medium',timeStyle:'short'});
const when=(value:number|null)=>value?dateTime.format(value)+' EAT':'Not recorded';
const status=(value:string|null)=>value?statuses[value]||value:'—';
const gps=(board:any)=>{
 if(board.lat==null||board.lng==null||board.lat===''||board.lng==='')return '';
 const lat=Number(board.lat),lng=Number(board.lng);
 return Number.isFinite(lat)&&Number.isFinite(lng)&&Math.abs(lat)<=90&&Math.abs(lng)<=180&&(lat!==0||lng!==0)?`${lat.toFixed(6)}, ${lng.toFixed(6)}`:'';
};
async function load(path:string,signal:AbortSignal){
 const response=await fetch(path,{signal});
 const body=await response.json().catch(()=>null);
 if(!response.ok||!body)throw Error(body?.error||'The register review could not be loaded. Try again.');
 return body;
}
async function apply(action:string,data:any){
 const result=await fetch(`/api/app?action=${action}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
 const body=await result.json().catch(()=>null);
 if(!result.ok||!body)throw Error(body?.error||'The register operation could not be confirmed. Try again.');
 return body;
}
function Dossier({detail}:{detail:any}){
 const {record,projects,schedules,events,moreEvents,ambiguous,archivedSchedules}=detail;
 const coord=gps(record),projectName=(id:number)=>projects.find((p:any)=>p.projectId===id)?.name||`Project #${id}`;
 return <article className="register-dossier">
  <header><p>Register #{record.id}</p><h3>{record.street||'Unnamed billboard'}</h3></header>
  <dl>
   <div><dt>Vendor</dt><dd>{record.vendor||'Not recorded'}</dd></div>
   <div><dt>Area</dt><dd>{[record.district,record.region].filter(Boolean).join(', ')||'Not recorded'}</dd></div>
   <div><dt>GPS</dt><dd>{coord?<a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(coord)}`} target="_blank" rel="noreferrer"><MapPin size={13}/>{coord}</a>:'Not recorded'}</dd></div>
   <div><dt>Media type</dt><dd>{types[record.mediaType]||record.mediaType||'Not recorded'}</dd></div>
   <div><dt>Registration</dt><dd>{record.registrationNumber||'Not recorded'}</dd></div>
   <div><dt>Dimensions</dt><dd>{Number(record.width)>0&&Number(record.height)>0?`${record.width} × ${record.height} m (W × H)`:'Not recorded'}</dd></div>
   {(record.from||record.to||record.facing)&&<div><dt>Direction</dt><dd>{[record.from,record.to].filter(t=>t&&t!=='—').join(' → ')||record.facing||'Not recorded'}</dd></div>}
  </dl>
  <div className="register-history"><h4>Project links</h4>{projects.length?<ul>{projects.map((p:any)=><li key={p.projectId}><span>{p.name}</span><small>{p.current?'Current link':'Previous link'}</small></li>)}</ul>:<p>No current or recorded past links.</p>}</div>
  <div className="register-history"><h4>Flight history</h4>
   {ambiguous.length>0&&<p className="register-warning">History cannot be assigned safely in {ambiguous.map(projectName).join(', ')} because records share a legacy ID.</p>}
   {schedules.length>0&&<div className="register-flight-schedules">{schedules.map((f:any)=><div key={f.projectId}><strong>{projectName(f.projectId)} · {status(f.status)}</strong><small>Start: {when(f.startAt)}</small><small>Scheduled expiry: {when(f.endAt)}</small></div>)}</div>}
   {archivedSchedules?.length>0&&<details><summary>{archivedSchedules.length} schedules retained from merges</summary><ul>{archivedSchedules.map((f:any,index:number)=><li key={index}><span>{f.project} · {status(f.status)} · originally record #{f.recordId}</span><small>Start: {when(f.startAt)} · Scheduled expiry: {when(f.endAt)}</small></li>)}</ul></details>}
   {events.length>0?<details><summary>{events.length}{moreEvents?'+':''} recorded status changes</summary><ul>{events.map((e:any)=><li key={e.id}><span>{projectName(e.projectId)} · {status(e.previousStatus)} → {status(e.status)}</span><small>{when(e.recordedAt)}</small></li>)}</ul>{moreEvents&&<p>Showing the latest 100 changes.</p>}</details>:<p>No audited flight status changes.</p>}
   {!schedules.length&&!ambiguous.length&&<p>No flight schedules recorded.</p>}
  </div>
 </article>;
}

function ReviewActions({pair,onChange}:{pair:any;onChange:(state:string,text:string)=>void}){
 const [busy,setBusy]=useState(''),[error,setError]=useState(''),[keep,setKeep]=useState(0);
 const [preview,setPreview]=useState<any>(null),[confirmation,setConfirmation]=useState('');
 const request=useRef('');
 const {state,version}=pair.decision;
 const ids={leftId:pair.left.id,rightId:pair.right.id,version};
 const act=async(action:string,payload:any,handle:(value:any)=>void)=>{
  setBusy(action);setError('');
  try{handle(await apply(action,{...ids,...payload}));}catch(e:any){setError(e.message);}
  finally{setBusy('');}
 };
 const decide=(decision:string)=>act('register-review-decision',{decision},()=>{
  onChange(decision,decision==='approved'?'Match approved. The records are still separate.':decision==='dismissed'?'Match dismissed. No billboard records changed.':'Match reopened for review.');
 });
 return <section className="register-review-actions" aria-label="Match decision">
  <div className="register-decision-bar"><div><strong>{decisions[state as keyof typeof decisions]}</strong>
   <p>{state==='pending'?'Approve only if both records refer to the same physical billboard.':state==='approved'?'Approved matches remain separate until you preview and confirm a merge.':'This match is hidden from the pending queue. Both records are unchanged.'}</p></div>
   <div>{state==='pending'?<><button type="button" className="register-action-primary" disabled={!!busy} onClick={()=>decide('approved')}>Approve match</button><button type="button" disabled={!!busy} onClick={()=>decide('dismissed')}>Dismiss match</button></>:
     <button type="button" disabled={!!busy} onClick={()=>decide('pending')}>Reopen match</button>}</div></div>
  {state==='approved'&&<div className="register-merge-panel">
   <fieldset disabled={!!busy}><legend>Which billboard should remain active?</legend>
    {[pair.left,pair.right].map(row=><label key={row.id}><input type="radio" name={`keep-${pair.left.id}-${pair.right.id}`} checked={keep===row.id} onChange={()=>{setKeep(row.id);setPreview(null);setConfirmation('');setError('');}}/>
     <span><strong>Keep #{row.id}</strong> · {row.street||'Unnamed billboard'}<small>{row.vendor||'Vendor not recorded'}</small></span></label>)}
   </fieldset>
   <p>The chosen record keeps its attributes and location. Project links and flight history are combined. The other record is archived.</p>
   <button type="button" disabled={!!busy||!keep} onClick={()=>act('register-merge-preview',{keepId:keep},value=>{setPreview(value);setConfirmation('');request.current=crypto.randomUUID();})}>
    {busy==='register-merge-preview'?'Checking linked records…':preview?'Refresh preview':'Preview merge'}</button>
   {preview&&<div className="register-merge-preview"><h4>Keep #{preview.keepId} · Archive #{preview.retireId}</h4>
    <p>{preview.projects.length} project links after merge ({preview.addedProjects} added) · {preview.flightSchedules} flight schedules reviewed</p>
    {preview.projects.length>0&&<p>{preview.projects.map((project:any)=>project.name).join(', ')}</p>}
    <p>{preview.bookings} bookings, {preview.assignments} field assignments, {preview.plans} saved plans and {preview.campaigns} campaign lists to update.</p>
    {preview.archivedSchedules.length>0&&<details><summary>{preview.archivedSchedules.length} older or overlapping schedules will be retained in flight history</summary><ul>{preview.archivedSchedules.map((row:any,index:number)=><li key={index}>{row.project} · {status(row.status)} · record #{row.fromId} · {when(row.startAt)} to {when(row.endAt)}</li>)}</ul></details>}
    {preview.blockers.length>0?<div role="alert" className="register-warning"><strong>Resolve these issues before merging</strong><ul>{preview.blockers.map((item:string)=><li key={item}>{item}</li>)}</ul></div>:
     <form onSubmit={event=>{event.preventDefault();if(confirmation!==preview.confirmation||busy)return;void act('register-merge-confirm',{keepId:keep,confirmation,fingerprint:preview.fingerprint,requestId:request.current},value=>onChange('merged',`Billboard #${value.keepId} now has ${value.projects} project links. Record #${value.retireId} was archived.`));}}>
      <label>Type <strong>{preview.confirmation}</strong> to confirm<input autoComplete="off" spellCheck={false} value={confirmation} onChange={e=>setConfirmation(e.target.value)} disabled={!!busy}/></label>
      <button type="submit" className="register-action-primary" disabled={!!busy||confirmation!==preview.confirmation}>{busy==='register-merge-confirm'?'Merging…':'Confirm merge'}</button>
     </form>}
   </div>}
  </div>}
  {error&&<p className="sd-error" role="alert">{error}</p>}
 </section>;
}

function Comparison({pair,onDecision}:{pair:any;onDecision:(state:string,text:string)=>void}){
 const [records,setRecords]=useState<any[]>([]),[error,setError]=useState(''),[revision,setRevision]=useState(0);
 useEffect(()=>{
  const controller=new AbortController();setError('');
  const ids=pair.decision.state==='merged'?[pair.decision.keepId]:[pair.left.id,pair.right.id];
  Promise.all(ids.map(id=>load(`/api/app?action=register-audit-detail&id=${id}`,controller.signal)))
   .then(rows=>{if(!controller.signal.aborted)setRecords(rows);}).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
  return()=>controller.abort();
 },[pair.left.id,pair.right.id,pair.decision.state,pair.decision.keepId,revision]);
 return <div id="register-comparison" className="register-comparison" aria-label="Billboard comparison">
  <p><strong>{levels[pair.tier as keyof typeof levels]}</strong> · {pair.reason}{pair.meters!==null?` · ${pair.meters} m apart`:''}</p>
  {pair.decision.state==='merged'&&<p>Merged into record #{pair.decision.keepId} on {when(pair.decision.mergedAt)}. The underlying original record is archived.</p>}
  {error?<p role="alert">{error} <button onClick={()=>setRevision(v=>v+1)}>Retry</button></p>:!records.length?<p role="status">Loading projects and flight history…</p>:<>
   <div className="register-dossiers">{records.map(detail=><Dossier key={detail.record.id} detail={detail}/>)}</div>
   {pair.decision.state!=='merged'&&<>
    <FaceVerificationAdmin key={`${pair.left.id}:${pair.right.id}`} leftId={pair.left.id} rightId={pair.right.id}/>
    <ReviewActions key={pair.decision.version} pair={pair} onChange={onDecision}/>
   </>}
  </>}
 </div>;
}

export default function RegisterAudit(){
 const [data,setData]=useState<any>(null),[open,setOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [page,setPage]=useState(0),[query,setQuery]=useState(''),[submitted,setSubmitted]=useState(''),[tier,setTier]=useState('');
 const [state,setState]=useState('pending'),[notice,setNotice]=useState('');
 const [picked,setPicked]=useState(''),[revision,setRevision]=useState(0);
 const refresh=useRef(false);
 const key=(pair:any)=>`${pair.left.id}:${pair.right.id}`;
 useEffect(()=>{
  if(!open)return;
  const controller=new AbortController();setBusy(true);setError('');
  const url=new URLSearchParams({action:'register-audit',page:String(page),q:submitted,tier,state});
  if(refresh.current){url.set('fresh','1');refresh.current=false;}
  load(`/api/app?${url}`,controller.signal).then(value=>{if(!controller.signal.aborted)setData(value);})
   .catch(e=>{if(!controller.signal.aborted)setError(e.message);})
   .finally(()=>{if(!controller.signal.aborted)setBusy(false);});
  return()=>controller.abort();
 },[open,page,submitted,tier,state,revision]);
 const reset=()=>{setPage(0);setPicked('');setError('');};
 const record=(billboard:any)=><div className="register-pair-record"><strong>{billboard.street||'Unnamed billboard'}</strong><small>#{billboard.id} · {billboard.vendor||'Vendor not recorded'}</small>
  <small>{billboard.district||billboard.region||gps(billboard)||'Location not recorded'}</small>
  <small title={billboard.projects.map((p:any)=>p.name).join(', ')}>{billboard.projects.length?billboard.projects.map((p:any)=>p.name).join(', '):'No current project'}</small></div>;
 return <section className="sd-panel register-audit" aria-label="Billboard duplicate review" aria-busy={busy}>
  <header><div><h2>Billboard duplicate review</h2><p>Review possible matches. Only an explicitly confirmed merge changes the active register.</p></div>
   <button disabled={busy} onClick={()=>{if(!open)setOpen(true);else {refresh.current=true;setRevision(v=>v+1);}}}><RefreshCw size={15}/>{open?'Scan again':'Scan register'}</button></header>
  {error&&<p role="alert" className="sd-error">{error}</p>}
  {notice&&<p role="status" className="register-decision-notice">{notice}</p>}
  {open&&busy&&!data&&<p role="status" className="sd-empty">Checking vendor, location and registration across the register…</p>}
  {data&&<>
   <div className="register-scan-summary" role="status"><span><strong>{n(data.scanned)}</strong> records scanned</span><span><strong>{n(data.flaggedRecords)}</strong> records flagged</span><span><strong>{n(data.unlocated)}</strong> without usable GPS</span><span>{when(data.generatedAt)}</span></div>
   <div className="register-decision-tabs" role="group" aria-label="Review status">
    {Object.entries(decisions).map(([id,text])=><button key={id} type="button" aria-pressed={state===id} disabled={busy} onClick={()=>{reset();setTier('');setState(id);}}>{text} <span>{n(data.statusCounts?.[id]||0)}</span></button>)}
   </div>
   <form className="register-audit-filters" onSubmit={e=>{e.preventDefault();reset();setSubmitted(query);}}>
    <label><span>Find a match</span><input type="search" maxLength={100} value={query} onChange={e=>setQuery(e.target.value)} placeholder="Record ID, vendor, location or project"/></label>
    <button type="submit" disabled={busy}><Search size={15}/>Search</button>
    <label><span>Match type</span><select value={tier} onChange={e=>{reset();setTier(e.target.value);}}><option value="">All matches ({n(data.totalPairs)})</option>{Object.entries(levels).map(([id,caption])=><option key={id} value={id}>{caption} ({n(data.tiersCount[id])})</option>)}</select></label>
    {(submitted||tier)&&<button type="button" onClick={()=>{reset();setSubmitted('');setQuery('');setTier('');}}>Clear filters</button>}
   </form>
   <p className="register-explainer">The list shows the strongest comparison per record and match type. A shared site or registration is evidence to review, not proof of a duplicate.</p>
   {data.filtered>0?<div className="register-audit-table"><table><caption className="planner-sr-only">Possible duplicate billboard comparisons</caption>
    <thead><tr><th>Record A</th><th>Record B</th><th>Why it was flagged</th><th>Compare</th></tr></thead>
    <tbody>{data.pairs.map((pair:any)=>{const selected=picked===key(pair);return <Pair key={key(pair)} pair={pair} selected={selected} record={record} toggle={()=>setPicked(selected?'':key(pair))}
     onDecision={(next:string,text:string)=>{setNotice(text);setPage(0);setTier('');setState(next);setRevision(v=>v+1);}}/>;})}</tbody>
   </table></div>:<p className="sd-empty">{data.totalPairs?'No matches meet these filters. Clear filters to see all comparisons.':state==='pending'?'No possible duplicate matches awaiting review.':`No ${decisions[state as keyof typeof decisions].toLowerCase()} matches yet.`}</p>}
   {data.filtered>0&&<footer className="register-audit-pagination"><span>{n(data.filtered)} comparisons · Page {data.page+1} of {data.pageCount}</span><button disabled={busy||!data.page} onClick={()=>{setPicked('');setPage(data.page-1);}}>Previous</button><button disabled={busy||data.page+1>=data.pageCount} onClick={()=>{setPicked('');setPage(data.page+1);}}>Next</button></footer>}
  </>}
 </section>;
}

function Pair({pair,selected,record,toggle,onDecision}:any){
 return <><tr data-selected={selected}><td>{record(pair.left)}</td><td>{record(pair.right)}</td><td><span className="register-tier" data-tier={pair.tier}>{levels[pair.tier as keyof typeof levels]}</span><p>{pair.reason}</p>{pair.meters!==null&&<small>{pair.meters} m apart</small>}</td>
  <td><button aria-expanded={selected} aria-label={`Compare records ${pair.left.id} and ${pair.right.id}`} onClick={toggle}>{selected?'Close':'Review'} <ChevronDown size={15}/></button></td></tr>
  {selected&&<tr><td colSpan={4}><Comparison key={pair.decision.state} pair={pair} onDecision={onDecision}/></td></tr>}</>;
}
