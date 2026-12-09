"use client";
import {DEFAULT_DICTIONARIES} from './inventory-dictionaries.mjs';
import SearchSelect from './SearchSelect';
import {useMemo,useState} from 'react';
import {validGpsCoordinates} from './tanzania-map.mjs';
import {validateRegisterFields} from './asset-register.mjs';
import {normalizeCsvHeader} from './csv-import.mjs';
export default function ImportReview({dictionaries=DEFAULT_DICTIONARIES,items,projectId,onCancel,onImport}:{dictionaries?:typeof DEFAULT_DICTIONARIES;items:any[];projectId:number;onCancel:()=>void;onImport:(items:any[])=>Promise<void>}) {
 const [rows,setRows]=useState(items.map(item=>({...item,include:true})));
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const [matches,setMatches]=useState<any[]|null>(null),[choices,setChoices]=useState<Record<number,string>>({}),[page,setPage]=useState(0);
 const pageSize=25;
 const problems=useMemo(()=>{
  return rows.map(row=>{
   if(!row.include)return 'Excluded';
   if(!validGpsCoordinates(row.lat,row.lng))return 'Enter valid latitude and longitude values';
   if(!String(row.street||'').trim())return 'Name required';
   if(!dictionaries.mediaType.some(([id]:any)=>id===row.mediaType))return 'Choose board type';
   try{validateRegisterFields(row,dictionaries.priority.map(([code]:any)=>code));}catch(e:any){return e.message;}
   return '';
  });
 },[rows,dictionaries]);
 const update=(index:number,key:string,value:any)=>setRows(current=>current.map((row,position)=>{
  if(position!==index)return row;
  if(key!=='width'&&key!=='height')return {...row,[key]:value};
  const numeric=value===''?'':Number(value);
  const next={...row,[key]:numeric};
  const width=key==='width'?numeric:row.width,height=key==='height'?numeric:row.height;
  const attributes={...(row.sourceAttributes||{})};
  const matching=(name:string)=>Object.keys(attributes).filter(header=>normalizeCsvHeader(header)===name||normalizeCsvHeader(header)===`${name} m`);
  for(const header of matching(key))attributes[header]=String(value);
  const dimensionHeaders=Object.keys(attributes).filter(header=>['dimension','dimensions','size','format','format size'].includes(normalizeCsvHeader(header)));
  for(const header of dimensionHeaders)attributes[header]=width!==''&&height!==''?`${width}x${height}`:'';
  next.sourceAttributes=attributes;
  return next;
 }));
 const ready=rows.flatMap((row,index)=>row.include&&!problems[index]?[{row,index}]:[]);
 const fields=[['street','Name'],['owner','Vendor'],['lat','Latitude'],['lng','Longitude'],['width','Width (m)','number'],['height','Height (m)','number'],['registrationNumber','Registration number'],['priority','Priority A / B / C'],['installations','Installations'],['mediaGroup','Media group'],['photoUrl','Photo URL']];
 const payload=(row:any)=>{const {include,...data}=row;return validateRegisterFields({...data,lat:Number(data.lat),lng:Number(data.lng)});};
 const review=matches?.map((match,index)=>({...match,input:ready[index],choice:choices[index]||'',key:index}))||[];
 const counts={link:0,already:0,new:0,blocking:0,occupied:0};
 for(const match of review){
  if(match.choice==='exclude')continue;
  const chosen=match.kind==='review'&&match.candidates.find((candidate:any)=>String(candidate.id)===match.choice);
  const kind=chosen?(chosen.alreadyLinked?'already':'link'):match.kind==='review'&&match.choice==='distinct'?'new':match.kind;
  if(kind==='review'||kind==='duplicate')counts.blocking++;else counts[kind as 'link'|'already'|'new']++;
  if(match.activeElsewhere||chosen?.activeElsewhere)counts.occupied++;
 }
 const submit=async()=>{
  setBusy(true);setError('');
  try{
   if(!matches){
    const response=await fetch('/api/app?action=inventory',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({projectId,previewImport:true,items:ready.map(entry=>payload(entry.row))})});
    const data=await response.json();
    if(!response.ok)throw Error(data.error||'The central register could not be checked.');
    setMatches(data.decisions);setChoices({});setPage(0);
   }else{
    await onImport(review.filter(match=>match.choice!=='exclude').map(match=>{
     const found=match.kind==='review'&&match.candidates.find((candidate:any)=>String(candidate.id)===match.choice);
     return {...payload(match.input.row),registerChoice:found?found.id:match.choice==='distinct'?'distinct':undefined,expectedInventoryId:found?found.id:match.inventoryId,expectedKind:match.kind==='new'||match.choice==='distinct'?'new':undefined};
    }));
   }
  }catch(e:any){setError(e.message||'Import failed.');}finally{setBusy(false);}
 };
 const pageCount=Math.max(1,Math.ceil((matches?review.length:rows.length)/pageSize));
 return <div className="import-review-backdrop"><section className="import-review studio-register-review" role="dialog" aria-modal="true" aria-label="Review billboard import" aria-busy={busy}>
  <header className="ops-heading"><div><h2>{matches?'Confirm billboard matches':'Review billboard list'}</h2><p>{matches?'Matched billboards are linked without changing the shared record. Confirm uncertain matches before continuing.':`${ready.length} ready · ${rows.length-ready.length} excluded or need attention. Verify vendor, coordinates and registration before checking the central register.`}</p></div><button onClick={onCancel} disabled={busy} aria-label="Close import review">Close</button></header>
  {error&&<p role="alert" className="ops-error">{error}</p>}
  {matches&&<div className="studio-match-summary" role="status"><span><b>{counts.new}</b> new</span><span><b>{counts.link}</b> to link</span><span><b>{counts.already}</b> already linked</span><span><b>{counts.blocking}</b> need review</span>{counts.occupied>0&&<strong>{counts.occupied} active on another project</strong>}</div>}
  {matches?<div className="ops-table" tabIndex={0} aria-label="Register match decisions"><table><thead><tr><th>Row</th><th>Billboard in file</th><th>Central register</th><th>Action</th></tr></thead><tbody>{review.slice(page*pageSize,(page+1)*pageSize).map(match=>{
   const matched=match.candidates.find((candidate:any)=>candidate.id===match.inventoryId||String(candidate.id)===match.choice);
   const status=match.choice==='exclude'?'Excluded':match.kind==='duplicate'?'Repeated in file':match.kind==='review'&&!match.choice?'Needs confirmation':matched?.alreadyLinked?'Already linked':matched?'Link existing':'Create new';
   return <tr key={match.key}><td>{match.input.index+2}</td><td><strong>{match.input.row.street}</strong><small>{match.input.row.owner||'Vendor not recorded'}</small></td><td>{matched?<><strong>{matched.name}</strong><small>{[matched.vendor,matched.registration,matched.meters===null?'':`${matched.meters} m away`].filter(Boolean).join(' · ')}</small>{matched.activeElsewhere&&<strong className="studio-occupied-label">Active on another project</strong>}</>:status}</td>
    <td><select value={match.choice} disabled={busy} aria-label={`Register decision for row ${match.input.index+2}`} onChange={e=>setChoices(data=>({...data,[match.key]:e.target.value}))}><option value="">{match.kind==='review'?'Choose a match':status==='Excluded'?'Restore row':status}</option>
     {match.kind==='review'&&match.candidates.map((candidate:any)=><option key={candidate.id} value={candidate.id}>{candidate.name} · #{candidate.id}{candidate.vendor?` · ${candidate.vendor}`:''}{candidate.meters===null?'':` · ${candidate.meters} m`}{candidate.activeElsewhere?' · Active elsewhere':''}</option>)}
     {match.kind==='review'&&match.allowDistinct&&<option value="distinct">This is a different billboard</option>}
     <option value="exclude">Exclude this row</option></select></td></tr>;
  })}</tbody></table></div>:<div className="ops-table" tabIndex={0} aria-label="Billboard list to import"><table><thead><tr><th>Import</th><th>Row</th>{fields.map(([key,title])=><th key={key}>{title}</th>)}<th>Dimensions (W × H)</th><th>Media type</th><th>Review</th></tr></thead><tbody>
   {rows.slice(page*pageSize,(page+1)*pageSize).map((row,offset)=>{const index=page*pageSize+offset;return <tr key={index}><td><input type="checkbox" disabled={busy} aria-label={`Include row ${index+2}`} checked={row.include} onChange={event=>update(index,'include',event.target.checked)}/></td><td>{index+2}</td>
    {fields.map(([key,title,type])=><td key={key}><input disabled={busy} type={type||'text'} min={type==='number'?0:undefined} max={type==='number'?100:undefined} step={type==='number'?'any':undefined} aria-label={`${title} row ${index+2}`} value={typeof row[key]==='number'&&Number.isNaN(row[key])?'':row[key]??''} onChange={event=>update(index,key,event.target.value)}/></td>)}
    <td>{Number(row.width)>0&&Number(row.height)>0?`${row.width} × ${row.height} m`:'Not recorded'}</td>
    <td><SearchSelect disabled={busy} aria-label={`Type row ${index+2}`} value={row.mediaType} onChange={event=>update(index,'mediaType',event.target.value)}>{dictionaries.mediaType.map(([id,label]:any)=><option key={id} value={id}>{label}</option>)}</SearchSelect></td><td>{problems[index]||'Ready'}</td></tr>;})}
  </tbody></table></div>}
  <footer><div className="studio-import-pages"><button disabled={busy||page===0} onClick={()=>setPage(p=>p-1)}>Previous</button><span>Page {page+1} of {pageCount}</span><button disabled={busy||page+1>=pageCount} onClick={()=>setPage(p=>p+1)}>Next</button></div>
   {matches?<button className="text-button" disabled={busy} onClick={()=>{setMatches(null);setPage(0);setError('');}}>Back to file</button>:<button className="text-button" disabled={busy} onClick={()=>setRows(current=>current.map((row,index)=>({...row,include:!problems[index]})))}>Exclude flagged rows</button>}
   <button className="primary-button" disabled={busy||(matches?counts.blocking>0||!(counts.link+counts.already+counts.new):!ready.length||rows.some((row,index)=>row.include&&problems[index]))} onClick={submit}>{busy?(matches?'Saving…':'Checking…'):matches?'Save confirmed rows':'Check central register'}</button></footer>
 </section></div>;
}
