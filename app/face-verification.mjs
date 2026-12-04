import {currentRegisterPair} from './register-audit.mjs';
import {mergeError as fail,requireRegisterAdmin,reviewIds,registerId} from './register-review-store.mjs';

const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const clean=(value,max)=>String(value??'').trim().slice(0,max);
const normalizedId=value=>value.normalize('NFKC').toUpperCase().replace(/[^\p{L}\p{N}]/gu,'');
const outcomeLabels={same_face:'Same face',different_faces:'Different faces',uncertain:'Unable to verify'};
const LIMIT=1200000;
const scopeSql=`WITH items AS (
  SELECT id, CAST(json_extract(data,'$.id') AS INTEGER) asset_id, COALESCE(json_extract(data,'$.projectId'),1) source_project
  FROM inventory WHERE id IN (?,?)
 ), current_projects AS (
  SELECT i.id inventory_id,p.id project_id,p.name,1 current FROM items i JOIN projects p ON p.id=i.source_project
   OR EXISTS(SELECT 1 FROM inventory_projects ip WHERE ip.inventory_id=i.id AND ip.project_id=p.id)
 ), prior_projects AS (
  SELECT i.id inventory_id,a.project_id,COALESCE(p.name, json_extract(a.detail,'$.before.projectName'), json_extract(a.detail,'$.after.projectName'),'') name,0 current
  FROM items i JOIN asset_activity a ON a.asset_id=i.asset_id AND json_valid(a.detail)
   AND json_extract(a.detail,'$.entity')='inventory_projects'
   AND COALESCE(json_extract(a.detail,'$.before.inventoryId'),json_extract(a.detail,'$.after.inventoryId'))=i.id
  LEFT JOIN projects p ON p.id=a.project_id WHERE a.project_id>0
 )
 SELECT inventory_id,project_id,name,current FROM current_projects
 UNION SELECT inventory_id,project_id,name,current FROM prior_projects
 ORDER BY inventory_id,project_id,current DESC,name`;
const scopeKey=(rows)=>JSON.stringify(rows.map(row=>JSON.stringify([row.inventory_id,row.project_id,row.name,row.current])));
const scopeGuard=`(SELECT json_group_array(json_array(inventory_id,project_id,name,current)||'') FROM (${scopeSql}))=json(?)`;
const display=(task)=>({
 id:task.id,status:task.status,assignedTo:task.assigned_to,assignee:task.assignee??'',assignedAt:task.assigned_at,
 submittedAt:task.submitted_at,cancelledAt:task.cancelled_at,instructions:task.instructions,
 records:JSON.parse(task.records),outcome:task.outcome,notes:task.notes,
});

export function faceVerificationSchema(db){
 return [
  db.prepare(`CREATE TABLE IF NOT EXISTS face_verification_tasks(id INTEGER PRIMARY KEY AUTOINCREMENT,
   left_id INTEGER NOT NULL,right_id INTEGER NOT NULL,assigned_to INTEGER NOT NULL,assigned_by INTEGER NOT NULL,
   assigned_at INTEGER NOT NULL,request_id TEXT NOT NULL UNIQUE,status TEXT NOT NULL CHECK(status IN ('assigned','submitted','cancelled')),
   records TEXT NOT NULL,instructions TEXT NOT NULL DEFAULT '',outcome TEXT,notes TEXT,submission_id TEXT UNIQUE,
   submitted_at INTEGER,cancelled_at INTEGER,cancelled_by INTEGER,CHECK(left_id<right_id))`),
  db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_face_verification_one_open ON face_verification_tasks(left_id,right_id) WHERE status='assigned'"),
  db.prepare('CREATE INDEX IF NOT EXISTS idx_face_verification_assignee ON face_verification_tasks(assigned_to,status,assigned_at)'),
  db.prepare('CREATE INDEX IF NOT EXISTS idx_face_verification_pair ON face_verification_tasks(left_id,right_id,assigned_at)'),
  db.prepare(`CREATE TABLE IF NOT EXISTS face_verification_evidence(task_id INTEGER NOT NULL,record_id INTEGER NOT NULL,
   placement_id TEXT,missing_reason TEXT,face_label TEXT NOT NULL,photo_data TEXT NOT NULL,PRIMARY KEY(task_id,record_id))`),
 ];
}

async function context(db,ids){
 const rows=(await db.prepare(scopeSql).bind(...ids).all()).results;
 if(rows.some(row=>/^(?:\s*)KZK\b/i.test(row.name)))return {eligible:false,reason:'KZK is excluded from this field workflow.'};
 const projects=ids.map(id=>{
  const own=rows.filter(row=>row.inventory_id===id);
  const current=own.filter(row=>row.current===1),past=own.filter(row=>row.current===0&&row.name);
  return {current,past,scope:current.length?current:past};
 });
 const [a,b]=projects.map(p=>new Set(p.scope.map(row=>row.project_id)));
 const across=a.size&&b.size&&(projects.some(p=>p.current.length))&&(a.size!==b.size||[...a].some(project=>!b.has(project)));
 if(!across)return {eligible:false,reason:'Only pairs from different projects can be sent for this check.'};
 return {eligible:true,rows,projects};
}
function taskSnapshot(pair,projectContext){
 return [pair.left,pair.right].map((b,i)=>({
  id:b.id,name:b.street||`Billboard #${b.id}`,vendor:b.vendor,district:b.district,region:b.region,type:b.mediaType,width:b.width,height:b.height,
  lat:b.lat,lng:b.lng,direction:[b.from,b.to].filter(v=>v&&v!=='—').join(' → ')||b.facing||'',
  projects:[...new Map(projectContext[i].scope.map(row=>[row.project_id,{name:row.name,current:row.current===1}])).values()],
 }));
}
function getTask(db,id){
 return db.prepare('SELECT t.*,u.name assignee FROM face_verification_tasks t LEFT JOIN users u ON u.id=t.assigned_to WHERE t.id=?').bind(id).first();
}
async function metadata(db,tasks){
 if(!tasks.length)return tasks;
 const {results}=await db.prepare(`SELECT task_id,record_id AS recordId,placement_id AS placementId,missing_reason AS missingReason,face_label AS faceLabel
  FROM face_verification_evidence WHERE task_id IN (SELECT value FROM json_each(?)) ORDER BY record_id`).bind(JSON.stringify(tasks.map(t=>t.id))).all();
 const groups=new Map();
 for(const row of results){const {task_id,...item}=row;const group=groups.get(task_id)||[];group.push(item);groups.set(task_id,group);}
 return tasks.map(task=>({...task,evidence:groups.get(task.id)||[]}));
}
export async function adminFaceVerification(db,user,body){
 requireRegisterAdmin(user);
 const ids=reviewIds(body);
 const eligibility=await context(db,ids);
 const {results}=await db.prepare(`SELECT t.*,u.name assignee FROM face_verification_tasks t LEFT JOIN users u ON u.id=t.assigned_to
  WHERE t.left_id=? AND t.right_id=? ORDER BY t.assigned_at DESC,t.id DESC LIMIT 25`).bind(...ids).all();
 const tasks=await metadata(db,results.map(display));
 if(!eligibility.eligible)return {eligible:false,tasks,reason:eligibility.reason,users:[]};
 const users=(await db.prepare("SELECT id,name,email FROM users WHERE role='field_user' ORDER BY name,id").all()).results;
 return {eligible:true,users,tasks};
}
export async function assignFaceVerification(db,user,body){
 requireRegisterAdmin(user);
 const ids=reviewIds(body),target=body.assignedTo,requestId=body.requestId,instructions=clean(body.instructions,600);
 if(!registerId(target)||!uuid(requestId))fail('Choose a field user and try again.');
 const replay=async()=>{
  const prior=await db.prepare('SELECT * FROM face_verification_tasks WHERE request_id=?').bind(requestId).first();
  if(!prior)return null;
  if(prior.left_id!==ids[0]||prior.right_id!==ids[1]||prior.assigned_to!==target||prior.instructions!==instructions||prior.assigned_by!==user.id)fail('This request was already used for a different assignment.',409);
  return {ok:true,id:prior.id};
 };
 const previous=await replay();if(previous)return previous;
 const version=(await db.prepare('SELECT version FROM billboard_register_revision WHERE id=1').first())?.version;
 const eligibility=await context(db,ids);
 if(!eligibility.eligible)fail(eligibility.reason,409);
 const pair=await currentRegisterPair(db,...ids);
 if(!pair)fail('The pair no longer meets the duplicate checks.',409);
 if(!await db.prepare("SELECT id FROM users WHERE id=? AND role='field_user'").bind(target).first())fail('Choose an active field user.',404);
 if(await db.prepare("SELECT id FROM face_verification_tasks WHERE left_id=? AND right_id=? AND status='assigned'").bind(...ids).first())fail('This pair already has an open field assignment. Cancel it before reassigning.',409);
 const snapshot=JSON.stringify(taskSnapshot(pair,eligibility.projects));
 try{
  await db.batch([
   db.prepare(`SELECT CASE WHEN (SELECT version FROM billboard_register_revision WHERE id=1)=? AND ${scopeGuard}
    AND EXISTS(SELECT 1 FROM users WHERE id=? AND role='field_user') THEN 1 ELSE json('Pair changed') END`).bind(version,...ids,scopeKey(eligibility.rows),target),
   db.prepare(`INSERT INTO face_verification_tasks(left_id,right_id,assigned_to,assigned_by,assigned_at,request_id,status,records,instructions)
    VALUES(?,?,?,?,?,?,'assigned',?,?)`).bind(...ids,target,user.id,Date.now(),requestId,snapshot,instructions),
  ]);
 }catch{const result=await replay();if(result)return result;fail('The assignment was not saved. Check whether the pair or assignment changed, then try again.',409);}
 return await replay();
}
export async function cancelFaceVerification(db,user,id){
 requireRegisterAdmin(user);
 if(!registerId(id))fail('Choose a field assignment.');
 const task=await getTask(db,id);
 if(!task)fail('The assignment is not available.',404);
 const scope=await context(db,[task.left_id,task.right_id]);
 if(!scope.eligible)fail(scope.reason,409);
 const updated=await db.prepare(`UPDATE face_verification_tasks SET status='cancelled',cancelled_at=?,cancelled_by=?
  WHERE id=? AND status='assigned' AND ${scopeGuard}`).bind(Date.now(),user.id,id,task.left_id,task.right_id,scopeKey(scope.rows)).run();
 if(!updated.meta.changes)fail('Only open assignments can be cancelled.',409);
 return {ok:true};
}
export async function fieldFaceVerifications(db,user){
 if(user?.role!=='field_user')fail('Only field users can open this task list.',403);
 const {results}=await db.prepare(`SELECT * FROM face_verification_tasks WHERE assigned_to=? AND status<>'cancelled'
  ORDER BY CASE WHEN status='assigned' THEN 0 ELSE 1 END, assigned_at DESC,id DESC LIMIT 100`).bind(user.id).all();
 return {tasks:await metadata(db,results.map(display))};
}
function photoData(value){
 if(typeof value!=='string'||value.length>LIMIT)fail('Choose a photo under 900 KB. Try retaking the photo if it is too large.');
 const match=/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
 if(!match||match[2].length%4!==0)fail('Upload a JPEG, PNG or WebP photo for each record.');
 let bytes;
 try{bytes=atob(match[2]);}catch{fail('The photo file could not be read.');}
 const valid=match[1]==='jpeg'?bytes.charCodeAt(0)===255&&bytes.charCodeAt(1)===216&&bytes.charCodeAt(2)===255
  :match[1]==='png'?bytes.startsWith('\x89PNG\r\n\x1a\n'):bytes.startsWith('RIFF')&&bytes.slice(8,12)==='WEBP';
 if(!valid)fail('The uploaded file is not a supported image.');
 return {type:match[1],bytes};
}
export async function submitFaceVerification(db,user,body){
 if(user?.role!=='field_user')fail('Only the assigned field user can submit evidence.',403);
 if(!registerId(body.id)||!uuid(body.submissionId))fail('Open a valid assignment first.');
 const task=await getTask(db,body.id);
 if(!task||task.assigned_to!==user.id)fail('The assignment is not available.',404);
 if(task.status==='submitted'&&task.submission_id===body.submissionId)return {ok:true,replayed:true};
 if(task.status!=='assigned')fail('This assignment is no longer open.',409);
 const ids=[task.left_id,task.right_id];
 const version=(await db.prepare('SELECT version FROM billboard_register_revision WHERE id=1').first())?.version;
 const eligibility=await context(db,ids);
 if(!eligibility.eligible||!await currentRegisterPair(db,...ids))fail('This pair changed and is no longer eligible. Contact your administrator.',409);
 const outcome=body.outcome,notes=clean(body.notes,2000);
 if(!Object.hasOwn(outcomeLabels,outcome))fail('Choose a verification result.');
 if(outcome!=='same_face'&&!notes)fail('Explain what differed or could not be verified.');
 if(!Array.isArray(body.evidence)||body.evidence.length!==2)fail('Provide evidence for both billboard records.');
 const items=ids.map(id=>{
  const item=body.evidence.find(entry=>entry?.recordId===id);
  if(!item)fail('Provide separate evidence for both billboard records.');
  const proposedId=clean(item.placementId,120),placementId=normalizedId(proposedId)?proposedId:'';
  const missingReason=clean(item.missingReason,240),faceLabel=clean(item.faceLabel,120);
  if(!faceLabel)fail('Describe the face or approach for each record.');
  if(!placementId&&(!missingReason||outcome!=='uncertain'))fail('Enter both vendor placement IDs, or choose Unable to verify and explain each missing ID.');
  photoData(item.photo);
  return {id,placementId,missingReason,faceLabel,photo:item.photo};
 });
 if(items[0].photo===items[1].photo)fail('Upload two separate photos, one for each record.');
 if(outcome==='same_face'&&normalizedId(items[0].placementId)!==normalizedId(items[1].placementId))fail('The vendor placement IDs differ. Use Unable to verify if the identity is still uncertain.');
 const now=Date.now();
 try{
  await db.batch([
   db.prepare(`SELECT CASE WHEN (SELECT version FROM billboard_register_revision WHERE id=1)=? AND ${scopeGuard}
    AND EXISTS(SELECT 1 FROM face_verification_tasks WHERE id=? AND assigned_to=? AND status='assigned') THEN 1 ELSE json('Assignment changed') END`).bind(version,...ids,scopeKey(eligibility.rows),task.id,user.id),
   ...items.map(row=>db.prepare(`INSERT INTO face_verification_evidence(task_id,record_id,placement_id,missing_reason,face_label,photo_data)
    VALUES(?,?,?,?,?,?)`).bind(task.id,row.id,row.placementId||null,row.placementId?null:row.missingReason,row.faceLabel,row.photo)),
   db.prepare("UPDATE face_verification_tasks SET status='submitted',outcome=?,notes=?,submission_id=?,submitted_at=? WHERE id=?")
    .bind(outcome,notes,body.submissionId,now,task.id),
  ]);
 }catch{
  const updated=await getTask(db,task.id);
  if(updated?.status==='submitted'&&updated.submission_id===body.submissionId)return {ok:true,replayed:true};
  fail('The evidence was not saved because this pair or assignment changed. Refresh and try again.',409);
 }
 return {ok:true};
}
export async function faceVerificationPhoto(db,user,id,recordId){
 if(!registerId(id)||!registerId(recordId))return null;
 const row=await db.prepare(`SELECT e.photo_data FROM face_verification_evidence e JOIN face_verification_tasks t ON t.id=e.task_id
  WHERE t.status='submitted' AND t.id=? AND e.record_id=? AND (?='admin' OR (?='field_user' AND t.assigned_to=?))`)
  .bind(id,recordId,user.role,user.role,user.id).first();
 if(!row)return null;
 const image=photoData(row.photo_data);
 return new Response(Uint8Array.from(image.bytes,char=>char.charCodeAt(0)),{headers:{'Content-Type':`image/${image.type}`,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
}
