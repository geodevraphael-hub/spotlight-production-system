export const mergeError=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
export function requireRegisterAdmin(user){
 if(user?.role!=='admin'||!Number.isSafeInteger(user.id)||user.id<1)mergeError('Only administrators can review or merge billboards.',403);
}
export const registerId=id=>Number.isSafeInteger(id)&&id>0;
export function reviewIds(body){
 const ids=[body?.leftId,body?.rightId].sort((a,b)=>a-b);
 if(!ids.every(registerId)||ids[0]===ids[1])mergeError('Choose two different billboard records.');
 return ids;
}
export const reviewKey=(left,right)=>`${left}:${right}`;
export function registerReviewSchema(db){
 return [
  db.prepare(`CREATE TABLE IF NOT EXISTS register_match_reviews(left_id INTEGER NOT NULL,right_id INTEGER NOT NULL,
   state TEXT NOT NULL CHECK(state IN ('pending','approved','dismissed','merged')),version INTEGER NOT NULL,reviewed_by INTEGER NOT NULL,reviewed_at INTEGER NOT NULL,
   sample TEXT NOT NULL,keep_id INTEGER,merged_by INTEGER,merged_at INTEGER,PRIMARY KEY(left_id,right_id),CHECK(left_id<right_id))`),
  db.prepare(`CREATE TABLE IF NOT EXISTS register_review_events(id INTEGER PRIMARY KEY,left_id INTEGER NOT NULL,right_id INTEGER NOT NULL,
   action TEXT NOT NULL,actor_id INTEGER NOT NULL,created_at INTEGER NOT NULL)`),
  db.prepare(`CREATE TABLE IF NOT EXISTS billboard_merge_archive(retired_id INTEGER PRIMARY KEY,canonical_id INTEGER NOT NULL,
   kept_at_merge INTEGER NOT NULL,retired_asset_id INTEGER NOT NULL,kept_asset_id INTEGER NOT NULL,request_id TEXT UNIQUE NOT NULL,
   actor_id INTEGER NOT NULL,merged_at INTEGER NOT NULL,retired_record TEXT NOT NULL,kept_record TEXT NOT NULL,
   original_projects TEXT NOT NULL,result TEXT NOT NULL)`),
  db.prepare('CREATE INDEX IF NOT EXISTS idx_billboard_merge_canonical ON billboard_merge_archive(canonical_id,retired_id)'),
  db.prepare(`CREATE TABLE IF NOT EXISTS billboard_merge_dependencies(id INTEGER PRIMARY KEY,retired_id INTEGER NOT NULL,
   entity TEXT NOT NULL,original_key TEXT NOT NULL,snapshot TEXT NOT NULL)`),
  db.prepare('CREATE INDEX IF NOT EXISTS idx_billboard_merge_dependencies ON billboard_merge_dependencies(retired_id,entity)'),
  db.prepare(`CREATE TABLE IF NOT EXISTS billboard_merge_activity_origins(activity_id INTEGER PRIMARY KEY,original_asset_id INTEGER NOT NULL)`),
 ];
}

export async function readArchivedBillboardSchedules(db,user,inventoryId){
 const {results}=await db.prepare(`SELECT CAST(json_extract(d.snapshot,'$.project_id') AS INTEGER) projectId,
  COALESCE(p.name,(SELECT json_extract(value,'$.name') FROM json_each(a.original_projects)
    WHERE json_extract(value,'$.id')=CAST(json_extract(d.snapshot,'$.project_id') AS INTEGER)),
    'Project #'||json_extract(d.snapshot,'$.project_id')) project,
  json_extract(d.snapshot,'$.flight_status') status,json_extract(d.snapshot,'$.start_at') startAt,
  json_extract(d.snapshot,'$.end_at') endAt,json_extract(d.snapshot,'$.recordId') recordId,
  json_extract(d.snapshot,'$.updated_at') updatedAt
  FROM billboard_merge_archive a JOIN billboard_merge_dependencies d ON d.retired_id=a.retired_id AND d.entity='flight_schedules'
  LEFT JOIN projects p ON p.id=CAST(json_extract(d.snapshot,'$.project_id') AS INTEGER)
  WHERE a.canonical_id=? AND (?='admin' OR p.created_by=? OR EXISTS(SELECT 1 FROM project_users pu WHERE pu.project_id=p.id AND pu.user_id=?))
  ORDER BY updatedAt DESC,d.id DESC`).bind(inventoryId,user.role,user.id,user.id).all();
 return results;
}
