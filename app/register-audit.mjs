import {validCoordinates} from './operations-rules.mjs';
import {mergeError,requireRegisterAdmin,reviewIds,reviewKey,readArchivedBillboardSchedules} from './register-review-store.mjs';

const clean=value=>String(value??'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const missing=new Set(['','unknown','none','not recorded','unassigned','unspecified area','n a','na']);
const known=value=>{const text=clean(value);return missing.has(text)?'':text;};
const usableGps=row=>validCoordinates(row.lat,row.lng)&&!(Number(row.lat)===0&&Number(row.lng)===0);
const side=value=>/\b(?:side|face|panel)\s+([a-z]|\d+)\b/.exec(value)?.[1]||'';
const conflict=(a,b)=>Boolean(a&&b&&a!==b);
const meterRadius=6371000,step=30;
const location=row=>{
 if(!usableGps(row))return null;
 const lat=Number(row.lat)*Math.PI/180,lng=Number(row.lng)*Math.PI/180,c=Math.cos(lat);
 return [meterRadius*c*Math.cos(lng),meterRadius*c*Math.sin(lng),meterRadius*Math.sin(lat)];
};
const indexEntry=row=>{
 const name=known(row.street),vendor=(known(row.vendor)||known(row.owner)).replace(/\s+(ltd|limited|company|co)$/,'');
 const type=known(row.mediaType),district=known(row.district),code=known(row.registrationNumber).replaceAll(' ','');
 return {row,point:location(row),name,vendor,type,code,side:side(name),from:known(row.from),to:known(row.to),facing:known(row.facing),
  lamp:type==='lamp post'||type==='lamppost',
  site:vendor&&type&&district&&name.length>=6?[type,vendor,district,name].join('|'):''};
};
const hasSize=row=>Number(row.width)>0&&Number(row.height)>0;
const differsInSize=(a,b)=>hasSize(a)&&hasSize(b)&&(Math.abs(Number(a.width)-Number(b.width))>=0.15||Math.abs(Number(a.height)-Number(b.height))>=0.15);
const tiers=['conflict','strong','review'];
const bound=(value,max)=>Math.max(0,Math.min(max,Math.trunc(Number(value)||0)));
const summary=row=>({id:row.id,street:row.street,vendor:(known(row.vendor)?row.vendor:row.owner)||row.vendor||'',mediaType:row.mediaType,district:row.district,region:row.region,
 lat:row.lat,lng:row.lng,registrationNumber:row.registrationNumber,width:row.width,height:row.height,from:row.from,to:row.to,facing:row.facing});

function compare(a,b){
 const meters=a.point&&b.point?Math.hypot(a.point[0]-b.point[0],a.point[1]-b.point[1],a.point[2]-b.point[2]):null;
 const vendorMatch=Boolean(a.vendor&&a.vendor===b.vendor),nameMatch=Boolean(a.name&&a.name===b.name);
 const sizeConflict=differsInSize(a.row,b.row);
 const directionsConflict=conflict(a.side,b.side)||conflict(a.from,b.from)||conflict(a.to,b.to)||conflict(a.facing,b.facing);
 let tier,reason,rank;
 if(a.code&&a.code===b.code){
  if(conflict(a.vendor,b.vendor)||conflict(a.type,b.type)||directionsConflict||sizeConflict||meters!==null&&meters>30){
   tier='conflict';reason='Same registration, but vendor, location or billboard attributes disagree';rank=12;
  }else if(meters===null){
   tier='review';reason='Same registration; GPS could not be compared';rank=10;
  }else{
   tier='strong';reason='Same registration and nearby GPS';rank=11;
  }
 }else{
  // Different filed registrations and explicitly different faces are not treated as duplicate installations.
  if(!a.type||a.type!==b.type||conflict(a.code,b.code)||directionsConflict)return null;
  if(meters===null){
   if(a.lamp||!a.site||a.site!==b.site||sizeConflict)return null;
   tier='review';reason='Same vendor, site and district; GPS missing on one or both records';rank=3;
  }else if(a.lamp||b.lamp){
   // Nearby poles on the same road are normal. Only nearly identical points merit review.
   if(meters>3||!vendorMatch||!nameMatch||sizeConflict)return null;
   tier='review';reason='Same lamp-post route and vendor, within 3 m; check whether these are separate poles';rank=5;
  }else if(vendorMatch&&nameMatch&&meters<=12&&!sizeConflict){
   tier='strong';reason='Matching vendor, site name and GPS within 12 m';rank=8;
  }else if(vendorMatch&&nameMatch&&meters<=25){
   tier='review';reason=sizeConflict?'Same vendor and site, but dimensions disagree':'Same vendor and site within 25 m';rank=6;
  }else if(meters<=4&&(vendorMatch||nameMatch)){
   tier='review';reason=vendorMatch?'Nearly identical GPS and same vendor; site names differ':'Nearly identical GPS and same site name; verify vendor';rank=4;
  }else return null;
 }
 const left=Math.min(a.row.id,b.row.id),right=Math.max(a.row.id,b.row.id);
 return {left,right,tier,reason,rank,meters:meters===null?null:Math.round(meters*10)/10};
}

/** Best comparison for each record in each evidence tier, without quadratic-sized review lists. */
export function compareRegisterRecords(rows){
 const grid=new Map(),codes=new Map(),sites=new Map(),best=new Map();
 const add=(index,key,entry)=>{if(!key)return;const group=index.get(key)||[];group.push(entry);index.set(key,group);};
 const key=parts=>parts.join(':');
 const wins=(a,b)=>b.rank-a.rank||(a.meters??Infinity)-(b.meters??Infinity)||a.left-b.left||a.right-b.right;
 let unlocated=0;
 for(const row of rows){
  const entry=indexEntry(row);
  const nearby=new Set(codes.get(entry.code)||[]);
  let cell;
  if(entry.point){
   cell=entry.point.map(value=>Math.floor(value/step));
   for(let x=-1;x<=1;x++)for(let y=-1;y<=1;y++)for(let z=-1;z<=1;z++){
    for(const candidate of grid.get(key([entry.type,cell[0]+x,cell[1]+y,cell[2]+z]))||[])nearby.add(candidate);
   }
  }else unlocated++;
  if(entry.site&&!entry.lamp){
   for(const candidate of sites.get(entry.site)||[])if(!entry.point||!candidate.point)nearby.add(candidate);
   add(sites,entry.site,entry);
  }
  for(const candidate of nearby){
   const pair=compare(entry,candidate);
   if(!pair)continue;
   for(const id of [pair.left,pair.right]){
    const idKey=`${id}:${pair.tier}`,current=best.get(idKey);
    if(!current||wins(pair,current)<0)best.set(idKey,pair);
   }
  }
  add(codes,entry.code,entry);
  if(cell)add(grid,key([entry.type,...cell]),entry);
 }
 const pairs=[...new Map([...best.values()].map(pair=>[`${pair.left}:${pair.right}`,pair])).values()]
  .sort((a,b)=>tiers.indexOf(a.tier)-tiers.indexOf(b.tier)||wins(a,b));
 const involved=new Set(pairs.flatMap(pair=>[pair.left,pair.right]));
 return {pairs,flaggedRecords:involved.size,unlocated,scanned:rows.length};
}

const fields=`i.id,CAST(json_extract(i.data,'$.id') AS INTEGER) assetId,
 COALESCE(json_extract(i.data,'$.projectId'),1) sourceProject,
 json_extract(i.data,'$.street') street,json_extract(i.data,'$.owner') owner,json_extract(i.data,'$.vendor') vendor,
 json_extract(i.data,'$.mediaType') mediaType,json_extract(i.data,'$.lat') lat,json_extract(i.data,'$.lng') lng,
 json_extract(i.data,'$.district') district,json_extract(i.data,'$.region') region,
 json_extract(i.data,'$.width') width,json_extract(i.data,'$.height') height,json_extract(i.data,'$.from') "from",
 json_extract(i.data,'$.to') "to",json_extract(i.data,'$.facing') facing,
 COALESCE(NULLIF(TRIM(json_extract(i.data,'$.registrationNumber')),''),json_extract(i.data,'$.sourceAttributes."Registration Number"'),
  json_extract(i.data,'$.sourceAttributes."REGISTRATION NUMBER"')) registrationNumber`;
const memberships=`SELECT ip.inventory_id AS inventoryId, p.id AS projectId,p.name
 FROM inventory_projects ip JOIN projects p ON p.id=ip.project_id
 UNION
 SELECT i.id,p.id,p.name FROM inventory i JOIN projects p ON p.id=COALESCE(json_extract(i.data,'$.projectId'),1)`;
const cache=new WeakMap();
export async function registerAudit(db,user,options={}){
 if(user?.role!=='admin')return null;
 const version=(await db.prepare('SELECT version FROM billboard_register_revision WHERE id=1').first())?.version;
 const now=Date.now();
 let data=cache.get(db);
 if(!data||data.version!==version||now-data.started>=60000||options.fresh){
  // Share the full-register index between concurrent review requests but never store it in the database.
  data={version,started:now,value:(async()=>{
   const [records,projects]=await Promise.all([
    db.prepare(`SELECT ${fields} FROM inventory i ORDER BY i.id`).all(),db.prepare(memberships).all(),
   ]);
   const rows=new Map(records.results.map(row=>[row.id,{...summary(row),projects:[]}]));
   for(const project of projects.results){
    const record=rows.get(project.inventoryId);
    if(record)record.projects.push({id:project.projectId,name:project.name});
   }
   const result=compareRegisterRecords(records.results);
   const search=new Map([...rows].map(([id,r])=>[id,clean([id,r.street,r.vendor,r.district,r.region,r.registrationNumber,...r.projects.map(project=>project.name)].join(' '))]));
   return {...result,rows,search};
  })()};
  cache.set(db,data);
 }
 let scan;
 try{scan=await data.value;}catch(error){if(cache.get(db)===data)cache.delete(db);throw error;}
 const decisions=(await db.prepare(`SELECT r.*,COALESCE(a.canonical_id,r.keep_id) canonical_id
  FROM register_match_reviews r LEFT JOIN billboard_merge_archive a ON a.retired_id=r.keep_id
  ORDER BY r.reviewed_at DESC,r.left_id,r.right_id`).all()).results;
 const byPair=new Map(decisions.map(decision=>[reviewKey(decision.left_id,decision.right_id),decision]));
 const statusCounts={pending:0,approved:0,dismissed:0,merged:0};
 const stateOf=record=>record?.state||'pending';
 const decisionOf=record=>record?{state:record.state,version:record.version,at:record.reviewed_at,keepId:record.canonical_id,mergedAt:record.merged_at}:{state:'pending',version:0};
 const status=['pending','approved','dismissed','merged'].includes(options.state)?options.state:'pending';
 const entries=scan.pairs.map(({left,right,tier,reason,meters})=>({tier,reason,meters,left:scan.rows.get(left),right:scan.rows.get(right),decision:decisionOf(byPair.get(reviewKey(left,right)))}));
 const indexed=new Set(entries.map(pair=>reviewKey(pair.left.id,pair.right.id)));
 for(const decision of decisions){
  if(decision.state==='pending'||indexed.has(reviewKey(decision.left_id,decision.right_id)))continue;
  if(decision.state!=='merged'&&(!scan.rows.has(decision.left_id)||!scan.rows.has(decision.right_id)))continue;
  const sample=JSON.parse(decision.sample);
  entries.push({...sample,left:scan.rows.get(decision.left_id)||sample.left,right:scan.rows.get(decision.right_id)||sample.right,decision:decisionOf(decision)});
 }
 for(const pair of entries)statusCounts[stateOf(pair.decision)]++;
 const byState=entries.filter(pair=>pair.decision.state===status);
 const tiersCount=Object.fromEntries(tiers.map(tier=>[tier,0]));
 for(const pair of byState)tiersCount[pair.tier]++;
 const tier=tiers.includes(options.tier)?options.tier:'';
 const words=clean(String(options.query||'').slice(0,100)).split(' ').filter(Boolean);
 const searchRecord=row=>scan.search.get(row.id)||clean([row.id,row.street,row.vendor,row.district,row.region,row.registrationNumber,row.projects?.map(project=>project.name).join(' ')].join(' '));
 const filtered=byState.filter(pair=>(!tier||tier===pair.tier)&&(!words.length||words.every(word=>searchRecord(pair.left).includes(word)||searchRecord(pair.right).includes(word))));
 const pageSize=20,pageCount=Math.max(1,Math.ceil(filtered.length/pageSize)),page=bound(options.page,pageCount-1);
 return {generatedAt:data.started,scanned:scan.scanned,flaggedRecords:scan.flaggedRecords,unlocated:scan.unlocated,totalPairs:byState.length,statusCounts,tiersCount,page,pageCount,filtered:filtered.length,
  pairs:filtered.slice(page*pageSize,(page+1)*pageSize)};
}

export async function currentRegisterPair(db,left,right){
 const {results}=await db.prepare(`SELECT ${fields} FROM inventory i WHERE i.id IN (?,?) ORDER BY i.id`).bind(left,right).all();
 if(results.length!==2)mergeError('One of these records is no longer in the active register. Rescan before continuing.',409);
 const candidate=compareRegisterRecords(results).pairs[0];
 if(!candidate)return null;
 const projects=(await db.prepare(`SELECT inventoryId,projectId,name FROM (${memberships}) WHERE inventoryId IN (?,?) ORDER BY name`).bind(left,right).all()).results;
 const make=row=>({...summary(row),projects:projects.filter(p=>p.inventoryId===row.id).map(p=>({id:p.projectId,name:p.name}))});
 return {tier:candidate.tier,reason:candidate.reason,meters:candidate.meters,left:make(results[0]),right:make(results[1])};
}

export async function decideRegisterMatch(db,user,body){
 requireRegisterAdmin(user);
 const ids=reviewIds(body),[left,right]=ids;
 const version=body.version;
 if(!Number.isSafeInteger(version)||version<0||!['approved','dismissed','pending'].includes(body.decision))mergeError('Choose a valid review decision.');
 const current=await db.prepare('SELECT * FROM register_match_reviews WHERE left_id=? AND right_id=?').bind(...ids).first();
 if(current?.state==='merged'||version!==(current?.version||0))mergeError('This review changed. Reload the list before continuing.',409);
 const pair=await currentRegisterPair(db,left,right);
 if(!pair&&(!current||body.decision==='approved'))mergeError('These records no longer match the scan. Refresh the register first.',409);
 if(body.decision==='pending'&&!current)mergeError('This match has not been reviewed.',409);
 const now=Date.now();
 const assert=db.prepare("SELECT CASE WHEN COALESCE((SELECT version FROM register_match_reviews WHERE left_id=? AND right_id=?),0)=? AND (SELECT COUNT(*) FROM inventory WHERE id IN (?,?))=2 THEN 1 ELSE json('Review changed') END").bind(left,right,version,left,right);
 const decision=body.decision;
 const write=db.prepare(`INSERT INTO register_match_reviews(left_id,right_id,state,version,reviewed_by,reviewed_at,sample) VALUES(?,?,?,?,?,?,?)
   ON CONFLICT(left_id,right_id) DO UPDATE SET state=excluded.state,version=excluded.version,reviewed_by=excluded.reviewed_by,reviewed_at=excluded.reviewed_at,sample=excluded.sample`)
   .bind(left,right,decision,version+1,user.id,now,pair?JSON.stringify(pair):current.sample);
 try{
  await db.batch([assert,write,db.prepare('INSERT INTO register_review_events(left_id,right_id,action,actor_id,created_at) VALUES(?,?,?,?,?)').bind(left,right,decision,user.id,now)]);
 }catch{mergeError('The review changed before saving. Reload the register and try again.',409);}
 return {ok:true,state:decision,version:version+1};
}

export async function registerAuditDetail(db,user,inventoryId){
 if(user?.role!=='admin')return null;
 const row=await db.prepare(`SELECT ${fields} FROM inventory i WHERE i.id=?`).bind(inventoryId).first();
 if(!row)return null;
 const [current,assignments]=await Promise.all([
  db.prepare(`SELECT projectId,name FROM (${memberships}) WHERE inventoryId=? ORDER BY name`).bind(inventoryId).all(),
  db.prepare(`SELECT DISTINCT a.project_id AS projectId,COALESCE(p.name,json_extract(a.detail,'$.before.projectName'),json_extract(a.detail,'$.after.projectName'),'Archived project #'||a.project_id) name
   FROM asset_activity a LEFT JOIN projects p ON p.id=a.project_id
   WHERE a.asset_id=? AND json_valid(a.detail) AND json_extract(a.detail,'$.entity')='inventory_projects'
   AND COALESCE(json_extract(a.detail,'$.before.inventoryId'),json_extract(a.detail,'$.after.inventoryId'))
    IN (SELECT ? UNION SELECT retired_id FROM billboard_merge_archive WHERE canonical_id=?)`).bind(row.assetId,inventoryId,inventoryId).all(),
 ]);
 const projects=new Map(current.results.map(p=>[p.projectId,{...p,current:true}]));
 for(const p of assignments.results)if(!projects.has(p.projectId))projects.set(p.projectId,{...p,current:false});
 const historicSchedules=await db.prepare(`SELECT DISTINCT f.project_id projectId,COALESCE(p.name,'Archived project #'||f.project_id) name
  FROM flight_schedules f LEFT JOIN projects p ON p.id=f.project_id WHERE f.asset_id=?
  AND EXISTS(SELECT 1 FROM billboard_merge_archive WHERE canonical_id=?)`).bind(row.assetId,inventoryId).all();
 for(const p of historicSchedules.results)if(!projects.has(p.projectId))projects.set(p.projectId,{...p,current:false});
 if(row.assetId===null||!projects.size)return {record:summary(row),projects:[...projects.values()],schedules:[],events:[],ambiguous:[]};
 // Flight history is keyed by the legacy asset ID. Never attribute it when another physical
 // register row used that same ID on the same project, even if one row was later removed.
 const ids=JSON.stringify([...projects.keys()]);
 const collisions=await db.prepare(`SELECT DISTINCT p.projectId FROM (
   SELECT projectId FROM (${memberships}) m JOIN inventory i ON i.id=m.inventoryId
   WHERE i.id<>? AND CAST(json_extract(i.data,'$.id') AS INTEGER)=?
   UNION SELECT project_id FROM asset_activity WHERE asset_id=? AND json_valid(detail)
    AND json_extract(detail,'$.entity')='inventory_projects'
    AND COALESCE(json_extract(detail,'$.before.inventoryId'),json_extract(detail,'$.after.inventoryId'),?)
      NOT IN (SELECT ? UNION SELECT retired_id FROM billboard_merge_archive WHERE canonical_id=?)
  ) p WHERE p.projectId IN (SELECT value FROM json_each(?))`).bind(inventoryId,row.assetId,row.assetId,inventoryId,inventoryId,inventoryId,ids).all();
 const ambiguous=collisions.results.map(p=>p.projectId);
 const safe=JSON.stringify([...projects.keys()].filter(id=>!ambiguous.includes(id)));
 const [schedule,history,archivedSchedules]=await Promise.all([
  db.prepare(`SELECT project_id projectId,flight_status status,start_at startAt,end_at endAt,updated_at updatedAt
   FROM flight_schedules WHERE asset_id=? AND project_id IN (SELECT value FROM json_each(?)) ORDER BY updated_at DESC`).bind(row.assetId,safe).all(),
  db.prepare(`SELECT id,project_id projectId,created_at recordedAt,event,
   json_extract(detail,'$.before.status') previousStatus,json_extract(detail,'$.after.status') status,
   COALESCE(json_extract(detail,'$.after.startAt'),json_extract(detail,'$.before.startAt')) startAt,
   COALESCE(json_extract(detail,'$.after.endAt'),json_extract(detail,'$.before.endAt')) endAt
   FROM asset_activity WHERE asset_id=? AND project_id IN (SELECT value FROM json_each(?)) AND json_valid(detail)
    AND json_extract(detail,'$.entity')='flight_schedules'
    AND (json_extract(detail,'$.before.status') IN ('flighted','expired','deflighted') OR json_extract(detail,'$.after.status') IN ('flighted','expired','deflighted'))
    AND json_extract(detail,'$.before.status') IS NOT json_extract(detail,'$.after.status')
    ORDER BY recordedAt DESC,id DESC LIMIT 101`).bind(row.assetId,safe).all(),
  readArchivedBillboardSchedules(db,user,inventoryId),
 ]);
 return {record:summary(row),projects:[...projects.values()],schedules:schedule.results,events:history.results.slice(0,100),
  moreEvents:history.results.length>100,ambiguous,archivedSchedules};
}
