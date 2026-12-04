// Campaign windows supplied for the existing production projects. Match both ID and
// title when seeding, so an unrelated project in a fresh database cannot inherit them.
const suppliedWindows=[
 [5,'KZK-OOH-2026','2026-08-02','2026-08-14','historical'],
 [24,'EAC BOND ARUSHA','2026-02-28','2026-03-09','historical'],
 [25,'LIGI KUU','2026-09','2026-10-29','historical'],
 [26,'25th EAC ANNIVESARY','2024-11-01','2024-11-10','historical'],
 [27,'Samia Kalamu Awards',null,null,'in-production'],
];

export async function setupProjectTimeline(db){
 await db.batch([
  db.prepare(`CREATE TABLE IF NOT EXISTS project_flight_windows(
   project_id INTEGER PRIMARY KEY, starts_on TEXT, ends_on TEXT,
   phase TEXT NOT NULL CHECK(phase IN ('historical','in-production')),
   source TEXT NOT NULL
  )`),
  ...suppliedWindows.map(([id,name,start,end,phase])=>db.prepare(`
   INSERT OR IGNORE INTO project_flight_windows(project_id,starts_on,ends_on,phase,source)
   SELECT id,?,?,?,'supplied-campaign-timeline' FROM projects WHERE id=? AND lower(trim(name))=lower(?)`)
   .bind(start,end,phase,id,name)),
 ]);
}

export const timelineFields=`COALESCE(w.starts_on,d.starts_on) starts_on,COALESCE(w.ends_on,d.ends_on) ends_on,
 w.phase timeline_phase,w.source timeline_source,p.created_at project_created_at`;
export const timelineJoins=`LEFT JOIN project_flight_windows w ON w.project_id=p.id
 LEFT JOIN project_dates d ON d.project_id=p.id`;

function dateOnlyTime(date){
 if(!date)return 0;
 return Date.parse(`${date.length===7?date+'-01':date}T00:00:00+03:00`)||0;
}
export function projectTimelineRow(row){
 const rankAt=dateOnlyTime(row.starts_on)||Number(row.project_created_at)||0;
 return {id:Number(row.project_id),name:row.project_name,startsOn:row.starts_on??null,endsOn:row.ends_on??null,
  phase:row.timeline_phase??null,source:row.timeline_source??(row.starts_on||row.ends_on?'project-dates':null),rankAt};
}

export function latestLinkedProject(projects,now=Date.now()){
 let latest=null;
 for(const p of projects){
  if(p.linked===false||(p.startsOn&&p.rankAt>now))continue;
  if(!latest||p.rankAt>latest.rankAt||(p.rankAt===latest.rankAt&&p.id>latest.id))latest=p;
 }
 return latest;
}
