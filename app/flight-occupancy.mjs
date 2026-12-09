import {inventoryMemberships,projectInventoryIds} from './project-inventory.mjs';
import {readArchivedBillboardSchedules} from './register-review-store.mjs';
import {latestLinkedProject,projectTimelineRow,timelineFields,timelineJoins} from './project-timeline.mjs';

const flightMembership=`(COALESCE(json_extract(i.data,'$.projectId'),1)=f.project_id
 OR EXISTS(SELECT 1 FROM inventory_projects ip WHERE ip.inventory_id=i.id AND ip.project_id=f.project_id))`;
/** Other accounts' project names and dates are not needed to flag an occupied site. */
export async function otherActiveFlights(db,projectId,now=Date.now(),ids=null){
 const scope=ids===null?projectInventoryIds:'SELECT value FROM json_each(?)';
 const rows=await db.prepare(`SELECT i.id FROM inventory i WHERE i.id IN (${scope}) AND EXISTS(
  SELECT 1 FROM flight_schedules f WHERE f.project_id<>? AND f.asset_id=CAST(json_extract(i.data,'$.id') AS INTEGER)
  AND ${flightMembership} AND f.flight_status IN ('flighted','expired') AND (f.start_at IS NULL OR f.start_at<=?))`)
  .bind(...(ids===null?[projectId,projectId]:[JSON.stringify(ids)]),projectId,now).all();
 return new Set(rows.results.map(row=>row.id));
}

/** Only authorized project names and history are disclosed, even for shared billboards. */
export async function billboardFlightHistory(db,user,inventoryId,projectId){
 if(!['admin','creator','planner','viewer'].includes(user.role))return null;
 const access=`(?='admin' OR p.created_by=? OR EXISTS(SELECT 1 FROM project_users pu WHERE pu.user_id=? AND pu.project_id=p.id))`;
 const allowed=await db.prepare(`SELECT i.id,CAST(json_extract(i.data,'$.id') AS INTEGER) assetId FROM inventory i
 WHERE i.id=? AND (?=0 OR i.id IN (${projectInventoryIds})) AND EXISTS(
 SELECT 1 FROM projects p WHERE (?=0 OR p.id=?) AND ${access} AND
  (COALESCE(json_extract(i.data,'$.projectId'),1)=p.id OR EXISTS(SELECT 1 FROM inventory_projects ip WHERE ip.inventory_id=i.id AND ip.project_id=p.id)))`)
 .bind(inventoryId,projectId,projectId,projectId,projectId,projectId,user.role,user.id,user.id).first();
 if(!allowed)return null;
 const args=[inventoryId,allowed.assetId,inventoryId,inventoryId,allowed.assetId,user.role,user.id,user.id,allowed.assetId];
 const members=`WITH retired AS (SELECT retired_id FROM billboard_merge_archive WHERE canonical_id=?),
  past_links AS (
   SELECT a.project_id FROM asset_activity a WHERE a.asset_id=? AND json_valid(a.detail)
    AND json_extract(a.detail,'$.entity')='inventory_projects'
    AND COALESCE(json_extract(a.detail,'$.before.inventoryId'),json_extract(a.detail,'$.after.inventoryId'))
      IN (SELECT ? UNION SELECT retired_id FROM retired)
  ),
  associated AS (
   SELECT project_id FROM (${inventoryMemberships}) WHERE inventory_id=?
   UNION SELECT project_id FROM flight_schedules WHERE asset_id=? AND EXISTS(SELECT 1 FROM retired)
   UNION SELECT project_id FROM past_links WHERE EXISTS(SELECT 1 FROM retired)
  ),
  permitted AS (SELECT p.id,p.name FROM projects p JOIN associated a ON p.id=a.project_id WHERE ${access})`;
 const [schedules,changes,external,archivedSchedules,projectRows]=await Promise.all([
  db.prepare(`${members} SELECT p.name AS project,f.flight_status status,f.start_at startAt,f.end_at endAt FROM flight_schedules f JOIN permitted p ON p.id=f.project_id WHERE f.asset_id=? ORDER BY f.updated_at DESC`).bind(...args).all(),
  db.prepare(`${members} SELECT p.name AS project,a.created_at recordedAt,
   json_extract(a.detail,'$.before.status') previousStatus,json_extract(a.detail,'$.after.status') status,
   COALESCE(json_extract(a.detail,'$.after.startAt'),json_extract(a.detail,'$.before.startAt')) startAt,
   COALESCE(json_extract(a.detail,'$.after.endAt'),json_extract(a.detail,'$.before.endAt')) endAt
  FROM asset_activity a JOIN permitted p ON p.id=a.project_id WHERE a.asset_id=? AND json_valid(a.detail)
   AND json_extract(a.detail,'$.entity')='flight_schedules'
   AND json_extract(a.detail,'$.before.status') IS NOT json_extract(a.detail,'$.after.status')
   AND (json_extract(a.detail,'$.after.status') IN ('flighted','expired','deflighted') OR json_extract(a.detail,'$.before.status') IN ('flighted','expired'))
   ORDER BY a.created_at DESC,a.id DESC LIMIT 50`).bind(...args).all(),
  otherActiveFlights(db,projectId,Date.now(),[inventoryId]),
  readArchivedBillboardSchedules(db,user,inventoryId),
  db.prepare(`${members} SELECT p.id project_id,p.name project_name,${timelineFields},f.flight_status flightStatus,
   EXISTS(SELECT 1 FROM inventory i WHERE i.id=? AND (p.id=COALESCE(json_extract(i.data,'$.projectId'),1)
    OR EXISTS(SELECT 1 FROM inventory_projects ip WHERE ip.inventory_id=i.id AND ip.project_id=p.id))) linked
   FROM projects p ${timelineJoins}
   LEFT JOIN flight_schedules f ON f.project_id=p.id AND f.asset_id=? AND p.id IN (SELECT id FROM permitted)
   WHERE p.id IN (SELECT id FROM permitted) OR (p.id IN (SELECT project_id FROM past_links) AND ${access})`)
   .bind(...args.slice(0,-1),inventoryId,allowed.assetId,user.role,user.id,user.id).all(),
 ]);
 const timeline=projectRows.results.map(row=>({...projectTimelineRow(row),linked:Boolean(row.linked),flightStatus:row.flightStatus}));
 const latest=latestLinkedProject(timeline);
 timeline.sort((a,b)=>Number(b.id===latest?.id)-Number(a.id===latest?.id)||b.rankAt-a.rankAt||b.id-a.id);
 return {schedules:schedules.results,changes:changes.results,activeElsewhere:projectId>0&&external.has(inventoryId),
  projectTimeline:timeline,latestProjectId:latest?.id??null,...(archivedSchedules.length?{archivedSchedules}:{})};
}
