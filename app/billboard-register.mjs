import {distance} from './campaign-road.mjs';
import {validCoordinates} from './operations-rules.mjs';
import {projectInventoryIds} from './project-inventory.mjs';
import {otherActiveFlights} from './flight-occupancy.mjs';
import {registerReviewSchema} from './register-review-store.mjs';

const normalize=value=>String(value??'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const vendor=asset=>normalize(asset.vendor||asset.owner).replace(/\s+(limited|ltd|company|co)$/,'');
const reliableVendor=asset=>{const name=vendor(asset);return ['unknown','not recorded','n a','na','none','unassigned'].includes(name)?'':name;};
const registration=asset=>{const code=normalize(asset.registrationNumber);return ['not recorded','n a','na','none','unknown'].includes(code)?'':code.replaceAll(' ','');};
const sizeCompatible=(a,b,key)=>!Number(a[key])||!Number(b[key])||Math.abs(Number(a[key])-Number(b[key]))<0.15;
const directions=['from','to','orientation','facing'];
const directionCompatible=(a,b)=>directions.every(key=>!normalize(a[key])||!normalize(b[key])||normalize(a[key])===normalize(b[key]));
const cell=0.0005;
const bucket=(lat,lng)=>`${lat}:${lng}`;
const fail=(message,status=400)=>{throw Object.assign(Error(message),{status});};
const add=(map,key,asset)=>{if(key){const rows=map.get(key)||[];rows.push(asset);map.set(key,rows);}};

export function createBillboardIndex(assets=[]){
 const registrations=new Map(),positions=new Map();
 function insert(asset){
  add(registrations,registration(asset),asset);
  if(validCoordinates(asset.lat,asset.lng))add(positions,bucket(Math.floor(asset.lat/cell),Math.floor(asset.lng/cell)),asset);
 }
 for(const asset of assets)insert(asset);
 return {insert,find(asset){
  const code=registration(asset),vendorName=reliableVendor(asset),name=normalize(asset.street),type=asset.mediaType;
  const coded=code?registrations.get(code)||[]:[];
  const raw=new Set(coded);
  if(validCoordinates(asset.lat,asset.lng)){
   const lat=Math.floor(asset.lat/cell),lng=Math.floor(asset.lng/cell);
   for(let y=-1;y<=1;y++)for(let x=-1;x<=1;x++)for(const row of positions.get(bucket(lat+y,lng+x))||[])raw.add(row);
  }
  const candidates=[];
  for(const row of raw){
   const meters=validCoordinates(asset.lat,asset.lng)&&validCoordinates(row.lat,row.lng)?distance(asset,row):Infinity;
   const sameCode=Boolean(code&&code===registration(row));
   const sameVendor=Boolean(vendorName&&vendorName===reliableVendor(row)),sameType=Boolean(type&&type===row.mediaType);
   const sameName=Boolean(name&&name===normalize(row.street));
   const consistent=sameType&&directionCompatible(asset,row)&&sizeCompatible(asset,row,'width')&&sizeCompatible(asset,row,'height');
   if(!sameCode&&!(sameType&&meters<=25&&(sameVendor||sameName||meters<=3)))continue;
   const strong=sameCode?meters<=30&&consistent&&(!vendorName||!reliableVendor(row)||sameVendor):
     sameVendor&&sameName&&consistent&&meters<=12&&(!code||!registration(row));
   candidates.push({row,strong,sameCode,meters:Number.isFinite(meters)?Math.round(meters):null});
  }
  candidates.sort((a,b)=>Number(b.strong)-Number(a.strong)||Number(b.sameCode)-Number(a.sameCode)||(a.meters??Infinity)-(b.meters??Infinity)||a.row.id-b.row.id);
  const strong=candidates.filter(entry=>entry.strong);
  // A clashing registration must be reviewed; an exact nearby match alone is not a reason to create another record.
  return {candidates,match:strong.length===1&&!candidates.some(entry=>entry.sameCode&&!entry.strong)?strong[0].row:null,
   allowDistinct:!strong.length&&!candidates.some(entry=>entry.sameCode)};
 }};
}

const slim=`SELECT id,source_id AS sourceId,
 CAST(json_extract(data,'$.id') AS INTEGER) AS assetId,json_extract(data,'$.street') AS street,
 json_extract(data,'$.owner') AS owner,json_extract(data,'$.vendor') AS vendor,
 COALESCE(NULLIF(json_extract(data,'$.registrationNumber'),''),json_extract(data,'$.sourceAttributes."Registration Number"'),json_extract(data,'$.sourceAttributes."REGISTRATION NUMBER"')) AS registrationNumber,json_extract(data,'$.mediaType') AS mediaType,
 json_extract(data,'$.lat') AS lat,json_extract(data,'$.lng') AS lng,
 json_extract(data,'$.width') AS width,json_extract(data,'$.height') AS height,
 json_extract(data,'$.from') AS "from",json_extract(data,'$.to') AS "to",
 json_extract(data,'$.orientation') AS orientation,json_extract(data,'$.facing') AS facing
 FROM inventory`;
export async function setupBillboardRegister(db){
 await db.batch([
  db.prepare('CREATE TABLE IF NOT EXISTS billboard_register_revision (id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL)'),
  db.prepare('INSERT OR IGNORE INTO billboard_register_revision(id,version) VALUES(1,0)'),
  ...['INSERT','UPDATE','DELETE'].map(event=>db.prepare(`CREATE TRIGGER IF NOT EXISTS billboard_register_${event.toLowerCase()} AFTER ${event} ON inventory BEGIN UPDATE billboard_register_revision SET version=version+1 WHERE id=1; END`)),
  db.prepare('CREATE TABLE IF NOT EXISTS project_billboard_imports(id INTEGER PRIMARY KEY,project_id INTEGER NOT NULL,inventory_id INTEGER NOT NULL,imported_by INTEGER NOT NULL,imported_at INTEGER NOT NULL,data TEXT NOT NULL)'),
  db.prepare('CREATE INDEX IF NOT EXISTS idx_billboard_import_project_inventory ON project_billboard_imports(project_id,inventory_id,imported_at)'),
  ...registerReviewSchema(db),
 ]);
}
function classify(items,master,selected,active){
 const register=createBillboardIndex(master),proposed=createBillboardIndex(),seenPhysical=new Set();
 return items.map((item,index)=>{
  const matches=register.find(item),incoming=proposed.find(item);
  const choices=matches.candidates.slice(0,20).map(({row,meters,strong})=>({id:row.id,name:row.street||`Billboard #${row.id}`,vendor:row.vendor||row.owner||'',registration:row.registrationNumber||'',meters,strong,alreadyLinked:selected.has(row.id),activeElsewhere:active.has(row.id)}));
  const repeated=incoming.match||incoming.candidates.find(entry=>entry.sameCode)?.row;
  if(repeated)return {kind:'duplicate',index,previous:Math.abs(repeated.id)-1,candidates:choices};
  proposed.insert({...item,id:-index-1});
  const choice=item.registerChoice;
  const approved=matches.candidates.find(({row})=>row.id===choice)?.row;
  if((choice==='distinct'&&!matches.allowDistinct)||(typeof choice==='number'&&(!approved||(matches.match&&matches.match.id!==choice))))return {kind:'review',index,candidates:choices,allowDistinct:matches.allowDistinct};
  const match=approved||matches.match;
  if(match){
   if(seenPhysical.has(match.id))return {kind:'duplicate',index,candidates:choices};
   seenPhysical.add(match.id);
   return {kind:selected.has(match.id)?'already':'link',index,inventoryId:match.id,candidates:choices,activeElsewhere:active.has(match.id)};
  }
  if(matches.candidates.length&&!(choice==='distinct'&&matches.allowDistinct))return {kind:'review',index,candidates:choices,allowDistinct:matches.allowDistinct};
  if(choice&&choice!=='distinct')return {kind:'review',index,candidates:choices,allowDistinct:matches.allowDistinct};
  return {kind:'new',index,candidates:choices};
 });
}

/** Read-only review queue: no records or historical events are merged by a similarity match. */
export async function billboardRegisterQuality(db){
 const {results:assets}=await db.prepare(slim).all(),index=createBillboardIndex();
 let flagged=0,unlocated=0;
 const examples=[];
 for(const asset of assets){
  if(!validCoordinates(asset.lat,asset.lng))unlocated++;
  const suspect=index.find(asset).candidates.find(entry=>entry.strong||entry.sameCode);
  if(suspect){
   flagged++;
   if(examples.length<35)examples.push({id:asset.id,name:asset.street,vendor:asset.vendor||asset.owner,otherId:suspect.row.id,otherName:suspect.row.street,reason:suspect.sameCode?'Shared registration number':'Matching vendor, name and nearby GPS'});
  }
  index.insert(asset);
 }
 return {flagged,unlocated,examples};
}
export async function registerProjectImport(db,user,projectId,items,preview=false){
 if(!items.length||items.length>5000)fail('Review between 1 and 5,000 billboards per import.');
 const version=(await db.prepare('SELECT version FROM billboard_register_revision WHERE id=1').first())?.version;
 const [master,members]=await Promise.all([db.prepare(slim).all(),db.prepare(projectInventoryIds).bind(projectId,projectId).all()]);
 const selected=new Set(members.results.map(row=>row.inventory_id));
 const potential=new Set(),register=createBillboardIndex(master.results);
 for(const item of items)for(const {row} of register.find(item).candidates)potential.add(row.id);
 const active=potential.size?await otherActiveFlights(db,projectId,Date.now(),[...potential]):new Set();
 const decisions=classify(items,master.results,selected,active);
 if(preview)return {decisions};
 if(decisions.some((decision,index)=>items[index].expectedKind==='new'&&decision.kind!=='new'||items[index].expectedInventoryId&&items[index].expectedInventoryId!==decision.inventoryId))fail('A match has changed since review. Go back and check the central register again.',409);
 if(decisions.some(row=>row.kind==='review'||row.kind==='duplicate')){
  const first=decisions.find(row=>row.kind==='review'||row.kind==='duplicate');
  fail(`Row ${first.index+2}: ${first.kind==='review'?'confirm the matching billboard in the register':'this billboard is repeated in this import'}. Review matches again before saving.`,409);
 }
 const now=Date.now(),usedIds=new Set(master.results.flatMap(row=>[row.sourceId,row.assetId]));
 const masterById=new Map(master.results.map(row=>[row.id,row]));
 const memberAssets=new Map(master.results.filter(row=>selected.has(row.id)).map(row=>[row.assetId,row.id]));
 const writes=[
  db.prepare("SELECT CASE WHEN (SELECT version FROM billboard_register_revision WHERE id=1)=? THEN 1 ELSE json('Register changed') END").bind(version),
  db.prepare("SELECT CASE WHEN EXISTS(SELECT 1 FROM projects WHERE id=?) THEN 1 ELSE json('Project removed') END").bind(projectId),
 ];
 let created=0,linked=0,already=0,occupied=0;
 const creates=[],links=[],snapshots=[];
 for(const row of decisions){
  const {registerChoice,expectedInventoryId,expectedKind,...item}=items[row.index];
  if(row.activeElsewhere)occupied++;
  const source=JSON.stringify(item);
  if(row.kind==='new'){
   let assetId;do{assetId=parseInt(crypto.randomUUID().replaceAll('-','').slice(0,12),16);}while(!assetId||usedIds.has(assetId));
   usedIds.add(assetId);created++;
   const masterData={...item,id:assetId,projectId,flightStatus:'unflighted',flightStage:'design',flightExpiry:'',flightStart:'',flightDurationDays:0};
   delete masterData.inventoryDbId;
   creates.push({assetId,data:masterData});
   snapshots.push({assetId,source});
  }else{
   if(row.kind==='link'){
    const candidate=masterById.get(row.inventoryId),current=memberAssets.get(candidate.assetId);
    if(current&&current!==candidate.id)fail(`Unable to link “${candidate.street}”: this project contains a different billboard with the same legacy ID. Review the two records first.`,409);
    linked++;memberAssets.set(candidate.assetId,candidate.id);
    links.push(row.inventoryId);
   }else already++;
   snapshots.push({inventoryId:row.inventoryId,source});
  }
 }
 // A few set-based statements per import rather than dozens of round trips or bound parameters per billboard.
 function chunks(rows,build){
  let entries=[],bytes=0;const encoder=new TextEncoder();
  const flush=()=>{if(entries.length){writes.push(build(`[${entries.join(',')}]`));entries=[];bytes=0;}};
  for(const row of rows){
   const value=JSON.stringify(row),size=encoder.encode(value).byteLength+1;
   if(bytes+size>500000)flush();
   entries.push(value);bytes+=size;
  }
  flush();
 }
 chunks(creates,chunk=>db.prepare(`INSERT INTO inventory(source_id,data,latitude,longitude,created_at)
  SELECT json_extract(value,'$.assetId'),json_extract(value,'$.data'),json_extract(value,'$.data.lat'),json_extract(value,'$.data.lng'),? FROM json_each(?)`).bind(now,chunk));
 chunks(creates.map(row=>row.assetId),chunk=>db.prepare('INSERT INTO inventory_projects(inventory_id,project_id,assigned_by,assigned_at) SELECT id,?,?,? FROM inventory WHERE source_id IN (SELECT value FROM json_each(?))').bind(projectId,user.id,now,chunk));
 chunks(links,chunk=>db.prepare('INSERT OR IGNORE INTO inventory_projects(inventory_id,project_id,assigned_by,assigned_at) SELECT value,?,?,? FROM json_each(?)').bind(projectId,user.id,now,chunk));
 chunks(snapshots,chunk=>db.prepare(`INSERT INTO project_billboard_imports(project_id,inventory_id,imported_by,imported_at,data)
  SELECT ?,COALESCE(json_extract(row.value,'$.inventoryId'),i.id),?,?,json_extract(row.value,'$.source')
  FROM json_each(?) row LEFT JOIN inventory i ON i.source_id=json_extract(row.value,'$.assetId')`).bind(projectId,user.id,now,chunk));
 try{await db.batch(writes);}catch{fail('The inventory changed during the import. No rows were saved. Review the matches again.',409);}
 return {imported:created+linked,created,linked,already,occupied,rejected:0};
}
