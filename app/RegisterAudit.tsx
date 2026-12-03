"use client";
import {useEffect,useRef,useState} from 'react';
import {ChevronDown,MapPin,RefreshCw,Search} from 'lucide-react';
import './register-audit.css';

const levels={conflict:'Registration conflict',strong:'Strong match',review:'Needs review'};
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
function Dossier({detail}:{detail:any}){
 const {record,projects,schedules,events,moreEvents,ambiguous}=detail;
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
   {events.length>0?<details><summary>{events.length}{moreEvents?'+':''} recorded status changes</summary><ul>{events.map((e:any)=><li key={e.id}><span>{projectName(e.projectId)} · {status(e.previousStatus)} → {status(e.status)}</span><small>{when(e.recordedAt)}</small></li>)}</ul>{moreEvents&&<p>Showing the latest 100 changes.</p>}</details>:<p>No audited flight status changes.</p>}
   {!schedules.length&&!ambiguous.length&&<p>No flight schedules recorded.</p>}
  </div>
 </article>;
}

function Comparison({pair}:{pair:any}){
 const [records,setRecords]=useState<any[]>([]),[error,setError]=useState(''),[revision,setRevision]=useState(0);
 useEffect(()=>{
  const controller=new AbortController();setError('');
  Promise.all([pair.left.id,pair.right.id].map(id=>load(`/api/app?action=register-audit-detail&id=${id}`,controller.signal)))
   .then(rows=>{if(!controller.signal.aborted)setRecords(rows);}).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
  return()=>controller.abort();
 },[pair.left.id,pair.right.id,revision]);
 return <div id="register-comparison" className="register-comparison" aria-label="Billboard comparison">
  <p><strong>{levels[pair.tier as keyof typeof levels]}</strong> · {pair.reason}{pair.meters!==null?` · ${pair.meters} m apart`:''}</p>
  {error?<p role="alert">{error} <button onClick={()=>setRevision(v=>v+1)}>Retry</button></p>:records.length<2?<p role="status">Loading projects and flight history…</p>:<div className="register-dossiers">{records.map(detail=><Dossier key={detail.record.id} detail={detail}/>)}</div>}
 </div>;
}

export default function RegisterAudit(){
 const [data,setData]=useState<any>(null),[open,setOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [page,setPage]=useState(0),[query,setQuery]=useState(''),[submitted,setSubmitted]=useState(''),[tier,setTier]=useState('');
 const [picked,setPicked]=useState(''),[revision,setRevision]=useState(0);
 const refresh=useRef(false);
 const key=(pair:any)=>`${pair.left.id}:${pair.right.id}`;
 useEffect(()=>{
  if(!open)return;
  const controller=new AbortController();setBusy(true);setError('');
  const url=new URLSearchParams({action:'register-audit',page:String(page),q:submitted,tier});
  if(refresh.current){url.set('fresh','1');refresh.current=false;}
  load(`/api/app?${url}`,controller.signal).then(value=>{if(!controller.signal.aborted)setData(value);})
   .catch(e=>{if(!controller.signal.aborted)setError(e.message);})
   .finally(()=>{if(!controller.signal.aborted)setBusy(false);});
  return()=>controller.abort();
 },[open,page,submitted,tier,revision]);
 const reset=()=>{setPage(0);setPicked('');setError('');};
 const record=(billboard:any)=><div className="register-pair-record"><strong>{billboard.street||'Unnamed billboard'}</strong><small>#{billboard.id} · {billboard.vendor||'Vendor not recorded'}</small>
  <small>{billboard.district||billboard.region||gps(billboard)||'Location not recorded'}</small>
  <small title={billboard.projects.map((p:any)=>p.name).join(', ')}>{billboard.projects.length?billboard.projects.map((p:any)=>p.name).join(', '):'No current project'}</small></div>;
 return <section className="sd-panel register-audit" aria-label="Billboard duplicate review" aria-busy={busy}>
  <header><div><h2>Billboard duplicate review</h2><p>Compare records in the central inventory. This review does not merge or delete anything.</p></div>
   <button disabled={busy} onClick={()=>{if(!open)setOpen(true);else {refresh.current=true;setRevision(v=>v+1);}}}><RefreshCw size={15}/>{open?'Scan again':'Scan register'}</button></header>
  {error&&<p role="alert" className="sd-error">{error}</p>}
  {open&&busy&&!data&&<p role="status" className="sd-empty">Checking vendor, location and registration across the register…</p>}
  {data&&<>
   <div className="register-scan-summary" role="status"><span><strong>{n(data.scanned)}</strong> records scanned</span><span><strong>{n(data.flaggedRecords)}</strong> records flagged</span><span><strong>{n(data.unlocated)}</strong> without usable GPS</span><span>{when(data.generatedAt)}</span></div>
   <form className="register-audit-filters" onSubmit={e=>{e.preventDefault();reset();setSubmitted(query);}}>
    <label><span>Find a match</span><input type="search" maxLength={100} value={query} onChange={e=>setQuery(e.target.value)} placeholder="Record ID, vendor, location or project"/></label>
    <button type="submit" disabled={busy}><Search size={15}/>Search</button>
    <label><span>Match type</span><select value={tier} onChange={e=>{reset();setTier(e.target.value);}}><option value="">All matches ({n(data.totalPairs)})</option>{Object.entries(levels).map(([id,caption])=><option key={id} value={id}>{caption} ({n(data.tiersCount[id])})</option>)}</select></label>
    {(submitted||tier)&&<button type="button" onClick={()=>{reset();setSubmitted('');setQuery('');setTier('');}}>Clear filters</button>}
   </form>
   <p className="register-explainer">The list shows the strongest comparison per record and match type. A shared site or registration is evidence to review, not proof of a duplicate.</p>
   {data.filtered>0?<div className="register-audit-table"><table><caption className="planner-sr-only">Possible duplicate billboard comparisons</caption>
    <thead><tr><th>Record A</th><th>Record B</th><th>Why it was flagged</th><th>Compare</th></tr></thead>
    <tbody>{data.pairs.map((pair:any)=>{const selected=picked===key(pair);return <Pair key={key(pair)} pair={pair} selected={selected} record={record} toggle={()=>setPicked(selected?'':key(pair))}/>;})}</tbody>
   </table></div>:<p className="sd-empty">{data.totalPairs?'No matches meet these filters. Clear filters to see all comparisons.':'No possible duplicate pairs were found under these checks.'}</p>}
   {data.filtered>0&&<footer className="register-audit-pagination"><span>{n(data.filtered)} comparisons · Page {data.page+1} of {data.pageCount}</span><button disabled={busy||!data.page} onClick={()=>{setPicked('');setPage(data.page-1);}}>Previous</button><button disabled={busy||data.page+1>=data.pageCount} onClick={()=>{setPicked('');setPage(data.page+1);}}>Next</button></footer>}
  </>}
 </section>;
}

function Pair({pair,selected,record,toggle}:any){
 return <><tr data-selected={selected}><td>{record(pair.left)}</td><td>{record(pair.right)}</td><td><span className="register-tier" data-tier={pair.tier}>{levels[pair.tier as keyof typeof levels]}</span><p>{pair.reason}</p>{pair.meters!==null&&<small>{pair.meters} m apart</small>}</td>
  <td><button aria-expanded={selected} aria-label={`Compare records ${pair.left.id} and ${pair.right.id}`} onClick={toggle}>{selected?'Close':'Review'} <ChevronDown size={15}/></button></td></tr>
  {selected&&<tr><td colSpan={4}><Comparison pair={pair}/></td></tr>}</>;
}
