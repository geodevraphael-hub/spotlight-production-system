import {currentRegisterPair} from './register-audit.mjs';
import {mergeError,requireRegisterAdmin,reviewIds} from './register-review-store.mjs';
import {dayKey} from './operations-rules.mjs';

const activeStatus=s=>['flighted','expired'].includes(s.flight_status);
const numericId=value=>/^[1-9]\d*$/.test(String(value))&&Number.isSafeInteger(Number(value));
const sameCost=(a={},b={})=>[...new Set([...Object.keys(a||{}),...Object.keys(b||{})])].every(key=>String(a?.[key]??'')===String(b?.[key]??''));
const unique=values=>[...new Set(values)];
const rename=(list,from,to)=>unique(list.map(value=>Number(value)===from?to:value));
const hash=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value))))).map(byte=>byte.toString(16).padStart(2,'0')).join('');
const guard=(db,test,args)=>db.prepare(`SELECT CASE WHEN (${test}) THEN 1 ELSE json('Merge snapshot changed') END`).bind(...args);

const projectLinks=`SELECT project_id,inventory_id,assigned_by,assigned_at FROM inventory_projects WHERE inventory_id IN (?,?)
 UNION ALL SELECT CAST(COALESCE(json_extract(i.data,'$.projectId'),1) AS INTEGER),i.id,NULL,NULL FROM inventory i WHERE i.id IN (?,?)
 AND COALESCE(json_extract(i.data,'$.projectId'),1)>0 ORDER BY project_id,inventory_id,assigned_at,assigned_by`;
const noCollision=`NOT EXISTS(SELECT 1 FROM inventory WHERE id NOT IN (?,?) AND (CAST(json_extract(data,'$.id') AS INTEGER) IN (?,?) OR source_id IN (?,?)))`;
const planHas=`EXISTS(SELECT 1 FROM json_each(CASE WHEN json_valid(data) THEN COALESCE(json_extract(data,'$.shortlist'),'[]') ELSE '[]' END)
 WHERE CAST(value AS INTEGER)=CASE WHEN json_extract(data,'$.identity')='inventory-db' THEN ? ELSE ? END)`;

/** Both preview and execution use the same reference reads and cancellation checks. */
async function inspect(db,user,body){
 const ids=reviewIds(body),[left,right]=ids,keep=body.keepId;
 if(!ids.includes(keep))mergeError('Choose which billboard to keep.');
 const retire=keep===left?right:left;
 const review=await db.prepare('SELECT state,version,reviewed_at,sample FROM register_match_reviews WHERE left_id=? AND right_id=?').bind(...ids).first();
 if(review?.state!=='approved'||review.version!==body.version)mergeError('Approve this match and reload it before preparing a merge.',409);
 const version=(await db.prepare('SELECT version FROM billboard_register_revision WHERE id=1').first())?.version;
 const [records,pair]=await Promise.all([
  db.prepare(`SELECT id,source_id,latitude,longitude,created_at,data,
   CAST(json_extract(data,'$.id') AS INTEGER) asset_id,
   COALESCE(json_extract(data,'$.projectId'),1) source_project,json_extract(data,'$.faces') faces
   FROM inventory WHERE id IN (?,?) ORDER BY id`).bind(...ids).all(),
  currentRegisterPair(db,...ids),
 ]);
 if(!pair)mergeError('The match no longer meets the duplicate checks. Rescan before continuing.',409);
 const current=records.results.find(row=>row.id===keep),retired=records.results.find(row=>row.id===retire);
 if(!current||!retired)mergeError('One of the billboards is no longer in the active register.',409);
 const keptAsset=Number(current.asset_id),oldAsset=Number(retired.asset_id);
 const blockers=[],tracked=[];
 const addBlock=message=>{if(!blockers.includes(message))blockers.push(message);};
 if(!numericId(keptAsset)||!numericId(oldAsset)||keptAsset===oldAsset||
  !await db.prepare(`SELECT 1 AS ok WHERE ${noCollision} AND NOT EXISTS(SELECT 1 FROM billboard_merge_archive WHERE retired_asset_id IN (?,?))`)
   .bind(keep,retire,keptAsset,oldAsset,keptAsset,oldAsset,keptAsset,oldAsset).first()){
  addBlock('One of these records shares a legacy asset ID. Resolve that identity conflict before merging.');
 }
 const assetScope=[keptAsset,oldAsset],invScope=[keep,retire];
 async function track(query,args,columns){
  const {results}=await db.prepare(`SELECT q.*,json_array(${columns.map(name=>`q.${name}`).join(',')}) AS _signature FROM (${query}) q`).bind(...args).all();
  const signature=JSON.stringify(results.map(row=>row._signature));
  tracked.push({sql:`(SELECT json_group_array(json_array(${columns.map(name=>`q.${name}`).join(',')})||'') FROM (${query}) q)=json(?)`,args:[...args,signature]});
  return results.map(({_signature,...row})=>row);
 }
 const [links,schedules,bookings,assignments,plans,oldPlans,campaigns,reports,photos]=await Promise.all([
  track(projectLinks,[...invScope,...invScope],['project_id','inventory_id','assigned_by','assigned_at']),
  track('SELECT * FROM flight_schedules WHERE asset_id IN (?,?) ORDER BY id',assetScope,['id','project_id','asset_id','stage','flight_status','start_at','end_at','duration_days','reminder_days','note','last_notified_at','created_by','created_at','updated_at']),
  track("SELECT id,inventory_id,project_id,face,starts_on,ends_on,status FROM bookings WHERE inventory_id IN (?,?) AND status!='cancelled' ORDER BY id",invScope,['id','inventory_id','project_id','face','starts_on','ends_on','status']),
  track(`SELECT id,project_id,asset_id,assigned_to,status,updated_at,CASE WHEN json_valid(report) THEN json_extract(report,'$.purpose') END purpose FROM validation_assignments WHERE asset_id IN (?,?) ORDER BY id`,assetScope,['id','project_id','asset_id','assigned_to','status','updated_at','purpose']),
  track(`SELECT id,project_id,data,updated_at FROM campaign_plans WHERE json_valid(data) AND ${planHas} ORDER BY id`,[retire,oldAsset],['id','project_id','data','updated_at']),
  track(`SELECT user_id id,data,updated_at FROM plans WHERE json_valid(data) AND ${planHas} ORDER BY id`,[retire,oldAsset],['id','data','updated_at']),
  ...[['project_campaigns','id','asset_ids'],['report_share_variants','token','excluded_assets'],['shared_lamppost_photos','id','asset_ids']].map(([table,key,column])=>
    track(`SELECT ${key} id,${column} data FROM ${table} WHERE json_valid(${column}) AND EXISTS(SELECT 1 FROM json_each(${column}) WHERE CAST(value AS INTEGER)=?) ORDER BY ${key}`,[retire],['id','data'])),
 ]);
 const projectIds=unique(links.map(row=>row.project_id)).sort((a,b)=>a-b);
 const {results:projects}=await db.prepare('SELECT id,name FROM projects WHERE id IN (SELECT value FROM json_each(?)) ORDER BY name,id').bind(JSON.stringify(projectIds)).all();
 if(projects.length!==projectIds.length)addBlock('A project link refers to a project that no longer exists. Resolve the link before merging.');
 const name=projectId=>projects.find(project=>project.id===projectId)?.name||`Project #${projectId}`;
 const sourceProjects=unique(links.filter(link=>link.inventory_id===retire).map(link=>link.project_id));
 const adopted=sourceProjects.filter(id=>!links.some(l=>l.inventory_id===keep&&l.project_id===id));

 const discard=[],move=[],retain=[];
 const currentFlights=new Map(schedules.filter(row=>row.asset_id===keptAsset).map(row=>[row.project_id,row]));
 for(const flight of schedules.filter(row=>row.asset_id===oldAsset)){
  const existing=currentFlights.get(flight.project_id);
  if(!existing){move.push(flight);continue;}
  if(activeStatus(flight)&&activeStatus(existing)&&['flight_status','stage','start_at','end_at','duration_days','reminder_days','note'].some(k=>flight[k]!==existing[k])){
   addBlock(`Conflicting active flight schedules in ${name(flight.project_id)}. Reconcile them before merging.`);
  }
  const rank=row=>activeStatus(row)?3:row.flight_status==='deflighted'?2:1;
  const useRetired=rank(flight)>rank(existing)||rank(flight)===rank(existing)&&flight.updated_at>existing.updated_at;
  const winner=useRetired?flight:existing,loser=useRetired?existing:flight;
  discard.push({...loser,recordId:useRetired?keep:retire});
  retain.push({id:winner.id,lastNotified:Math.max(existing.last_notified_at||0,flight.last_notified_at||0)||null});
  if(useRetired)move.push(flight);
 }

 const today=dayKey();
 const live=bookings.filter(b=>b.ends_on>=today);
 const newBookings=live.filter(b=>b.inventory_id===retire);
 const oldBookings=live.filter(b=>b.inventory_id===keep);
 if(newBookings.some(b=>b.face>(Number(current.faces)||1)))addBlock('An upcoming booking uses a face number not available on the billboard being kept.');
 if(newBookings.some(b=>oldBookings.some(other=>b.face===other.face&&b.starts_on<=other.ends_on&&b.ends_on>=other.starts_on)))addBlock('There are overlapping active or future bookings for the same face. Resolve the bookings first.');
 const assignmentKeys=new Set(assignments.filter(a=>a.asset_id===keptAsset).map(a=>`${a.project_id}:${a.assigned_to}`));
 if(assignments.some(a=>a.asset_id===oldAsset&&assignmentKeys.has(`${a.project_id}:${a.assigned_to}`)))addBlock('A field user has validation records on both billboards in the same project. Resolve the duplicate assignment first.');
 if(assignments.some(a=>a.asset_id===oldAsset&&a.purpose==='pole-gps'&&['assigned','in_progress'].includes(a.status)))addBlock('Complete the retired billboard’s open pole GPS verification before merging.');
 // Refuse to migrate onto a different physical asset already in either project.
 if(schedules.some(f=>!projectIds.includes(f.project_id))||assignments.some(f=>!projectIds.includes(f.project_id))){
  // A historic/unlinked schedule can still be kept in the register with explicit provenance;
  // it must never silently make an unlinked project member or start sending reminders.
  const unlinked=schedules.filter(f=>!projectIds.includes(f.project_id));
  if(unlinked.some(activeStatus)||assignments.some(a=>!projectIds.includes(a.project_id)&&['assigned','in_progress'].includes(a.status)))addBlock('An active flight or field assignment has no current project link. Resolve it before merging.');
 }

 const planUpdates=[];
 for(const [table,rows] of [['campaign_plans',plans],['plans',oldPlans]]){
  for(const row of rows){
   const plan=JSON.parse(row.data),modern=plan.identity==='inventory-db',from=modern?retire:oldAsset,to=modern?keep:keptAsset;
   const costs={...plan.costs};
   if(!Array.isArray(plan.shortlist))continue;
   if(plan.shortlist.some(id=>Number(id)===to)&&costs[from]&&costs[to]&&!sameCost(costs[from],costs[to]))addBlock('A saved plan includes both billboards with different prices. Reconcile the prices before merging.');
   if(Object.hasOwn(costs,from)){costs[to]??=costs[from];delete costs[from];}
   planUpdates.push({table,row,data:JSON.stringify({...plan,shortlist:rename(plan.shortlist,from,to),costs})});
  }
 }
 const lists=[['project_campaigns','id','asset_ids',campaigns],['report_share_variants','token','excluded_assets',reports],['shared_lamppost_photos','id','asset_ids',photos]];
 const fingerprint=await hash({user:user.id,ids,keep,decision:[review.version,review.reviewed_at],pair,assets:records.results,
  refs:[links,schedules,bookings,assignments,plans,oldPlans,campaigns,reports,photos],today});
 return {ids,review,keep,retire,keptAsset,oldAsset,version,projectIds,projects,pair,tracked,discard,move,retain,lists,planUpdates,blockers,fingerprint,links,
  public:{keepId:keep,retireId:retire,fingerprint,projects,addedProjects:adopted.length,flightSchedules:schedules.length,
   archivedSchedules:discard.map(row=>({project:name(row.project_id),status:row.flight_status,startAt:row.start_at,endAt:row.end_at,fromId:row.recordId})),
   currentScheduleMoves:move.length,bookings:bookings.filter(b=>b.inventory_id===retire).length,plans:planUpdates.length,campaigns:campaigns.length,assignments:assignments.filter(a=>a.asset_id===oldAsset).length,
   blockers,confirmation:`MERGE ${keep}`}};
}

export async function previewRegisterMerge(db,user,body){
 requireRegisterAdmin(user);
 return (await inspect(db,user,body)).public;
}

export async function mergeRegisterMatch(db,user,body){
 requireRegisterAdmin(user);
 const ids=reviewIds(body);
 if(!ids.includes(body.keepId)||body.confirmation!==`MERGE ${body.keepId}`||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(body.requestId||'')||!/^[0-9a-f]{64}$/.test(body.fingerprint||'')){
  mergeError('Preview the merge and enter the exact confirmation before saving.');
 }
 const replay=async()=>{
  const row=await db.prepare('SELECT retired_id,kept_at_merge,actor_id,result FROM billboard_merge_archive WHERE request_id=?').bind(body.requestId).first();
  if(!row)return null;
  if(row.actor_id!==user.id||row.kept_at_merge!==body.keepId||!ids.includes(row.retired_id))mergeError('This request was already used for a different merge.',409);
  return JSON.parse(row.result);
 };
 const receipt=await replay();if(receipt)return receipt;
 const ctx=await inspect(db,user,body);
 if(ctx.blockers.length)mergeError(ctx.blockers.join(' '),409);
 if(ctx.fingerprint!==body.fingerprint)mergeError('The billboards or their linked records changed. Preview the merge again.',409);
 const {keep,retire,keptAsset,oldAsset}=ctx;
 const now=Date.now(),result={ok:true,keepId:keep,retireId:retire,projects:ctx.projects.length,archivedSchedules:ctx.discard.length};
 const writes=[
  guard(db,'(SELECT version FROM billboard_register_revision WHERE id=1)=?',[ctx.version]),
  guard(db,"EXISTS(SELECT 1 FROM users WHERE id=? AND role='admin')",[user.id]),
  guard(db,"EXISTS(SELECT 1 FROM register_match_reviews WHERE left_id=? AND right_id=? AND state='approved' AND version=? AND reviewed_at=?)",[...ids,ctx.review.version,ctx.review.reviewed_at]),
  guard(db,noCollision,[keep,retire,keptAsset,oldAsset,keptAsset,oldAsset]),
  guard(db,'(SELECT COUNT(*) FROM projects WHERE id IN (SELECT value FROM json_each(?)))=?',[JSON.stringify(ctx.projectIds),ctx.projectIds.length]),
  ...ctx.tracked.map(({sql,args})=>guard(db,sql,args)),
 ];
 const snapshot=`json_object('id',id,'sourceId',source_id,'latitude',latitude,'longitude',longitude,'createdAt',created_at,'data',json(data))`;
 const savedProjects=JSON.stringify(ctx.projects);
 writes.push(db.prepare(`INSERT INTO billboard_merge_archive(retired_id,canonical_id,kept_at_merge,retired_asset_id,kept_asset_id,request_id,actor_id,merged_at,retired_record,kept_record,original_projects,result)
 SELECT ?,?,?,?,?,?,?,?,(SELECT ${snapshot} FROM inventory WHERE id=?),(SELECT ${snapshot} FROM inventory WHERE id=?),?,?`)
  .bind(retire,keep,keep,oldAsset,keptAsset,body.requestId,user.id,now,retire,keep,savedProjects,JSON.stringify(result)));
 writes.push(db.prepare('UPDATE billboard_merge_archive SET canonical_id=? WHERE canonical_id=?').bind(keep,retire));
 // Copy the retiree's previously explicit memberships and its legacy source membership.
 writes.push(db.prepare(`INSERT OR IGNORE INTO inventory_projects(inventory_id,project_id,assigned_by,assigned_at)
  SELECT ?,project_id,COALESCE(assigned_by,?),COALESCE(assigned_at,?) FROM (${projectLinks}) WHERE inventory_id=?
  ORDER BY assigned_at IS NULL,assigned_at`).bind(keep,user.id,now,keep,retire,keep,retire,retire));
 const archive=(entity,key,data)=>db.prepare('INSERT INTO billboard_merge_dependencies(retired_id,entity,original_key,snapshot) VALUES(?,?,?,?)').bind(retire,entity,String(key),JSON.stringify(data));
 writes.push(archive('inventory_projects',retire,ctx.links));
 // Write original linkage into each archived schedule or migration entry. Source history and actor data stay intact.
 for(const row of ctx.discard){
  writes.push(archive('flight_schedules',row.id,row),db.prepare('DELETE FROM flight_schedules WHERE id=?').bind(row.id));
 }
 for(const row of ctx.move)writes.push(db.prepare('UPDATE flight_schedules SET asset_id=? WHERE id=?').bind(keptAsset,row.id));
 for(const row of ctx.retain)writes.push(db.prepare('UPDATE flight_schedules SET last_notified_at=? WHERE id=?').bind(row.lastNotified,row.id));
 for(const table of ['bookings','actual_costs','project_billboard_imports'])writes.push(db.prepare(`UPDATE ${table} SET inventory_id=? WHERE inventory_id=?`).bind(keep,retire));
 writes.push(db.prepare(`UPDATE validation_assignments SET asset_id=?,report=CASE WHEN json_valid(report) AND CAST(json_extract(report,'$.inventoryId') AS INTEGER)=? THEN json_set(report,'$.inventoryId',?) ELSE report END WHERE asset_id=?`).bind(keptAsset,retire,keep,oldAsset));
 for(const table of ['issue_tasks','notification_audit','notification_jobs'])writes.push(db.prepare(`UPDATE ${table} SET asset_id=? WHERE asset_id=?`).bind(keptAsset,oldAsset));
 for(const {table,row,data} of ctx.planUpdates){
  const key=table==='plans'?'user_id':'id';
  writes.push(archive(table,row.id,row),db.prepare(`UPDATE ${table} SET data=?,updated_at=? WHERE ${key}=?`).bind(data,now,row.id));
 }
 for(const [table,key,column,rows] of ctx.lists){
  for(const row of rows){
   const next=JSON.stringify(rename(JSON.parse(row.data),retire,keep));
   writes.push(archive(table,row.id,row),db.prepare(`UPDATE ${table} SET ${column}=?${table==='project_campaigns'?',version=version+1':''} WHERE ${key}=?`).bind(next,row.id));
  }
 }
 writes.push(db.prepare('DELETE FROM inventory_projects WHERE inventory_id=?').bind(retire));
 writes.push(db.prepare('DELETE FROM inventory WHERE id=?').bind(retire));
 writes.push(db.prepare('INSERT OR IGNORE INTO billboard_merge_activity_origins(activity_id,original_asset_id) SELECT id,asset_id FROM asset_activity WHERE asset_id=?').bind(oldAsset));
 writes.push(db.prepare('UPDATE asset_activity SET asset_id=? WHERE asset_id=?').bind(keptAsset,oldAsset));
 writes.push(db.prepare("UPDATE register_match_reviews SET state='merged',version=version+1,keep_id=?,merged_by=?,merged_at=? WHERE left_id=? AND right_id=?").bind(keep,user.id,now,...ids));
 writes.push(db.prepare('INSERT INTO register_review_events(left_id,right_id,action,actor_id,created_at) VALUES(?,?,\'merged\',?,?)').bind(...ids,user.id,now));
 const before={inventoryId:retire,billboardName:ctx.pair.left.id===retire?ctx.pair.left.street:ctx.pair.right.street,registerState:'Separate record'};
 const after={inventoryId:keep,billboardName:ctx.pair.left.id===keep?ctx.pair.left.street:ctx.pair.right.street,registerState:'Canonical record',projectLinks:ctx.projects.map(project=>project.name).join(', '),archivedFlightSchedules:ctx.discard.length};
 const audit=JSON.stringify({schemaVersion:2,entity:'billboard_merge_archive',operation:'update',actor:{id:user.id,name:user.name||`User ${user.id}`,role:user.role},before,after});
 writes.push(db.prepare(`INSERT INTO asset_activity(project_id,asset_id,actor_id,event,detail,created_at)
  SELECT value,?,?,'Confirmed billboard merge',?,? FROM json_each(?)`).bind(keptAsset,user.id,audit,now,JSON.stringify(ctx.projectIds.length?ctx.projectIds:[0])));
 try{await db.batch(writes);}catch(error){
  const previous=await replay();if(previous)return previous;
  if(error instanceof Error)console.error('Billboard merge transaction rolled back:',error.name);
  mergeError('The merge was not saved. No records were combined. Refresh the preview and try again.',409);
 }
 return result;
}
