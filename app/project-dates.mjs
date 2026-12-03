import {calendarDate} from './campaign-road.mjs';

export function projectDates(input,required=true){
 const start=input?.starts_on??'',end=input?.ends_on??'';
 if(!required&&!start&&!end)return null;
 const starts_on=calendarDate(start),ends_on=calendarDate(end);
 if(ends_on<starts_on)throw Error('The project end date cannot be before its start date.');
 return {starts_on,ends_on};
}
export const projectDatesTable='CREATE TABLE IF NOT EXISTS project_dates (project_id INTEGER PRIMARY KEY,starts_on TEXT NOT NULL,ends_on TEXT NOT NULL,CHECK(starts_on<=ends_on))';
export function insertProjectDates(db,token,dates){
 return db.prepare('INSERT INTO project_dates(project_id,starts_on,ends_on) SELECT id,?,? FROM projects WHERE share_token=?').bind(dates.starts_on,dates.ends_on,token);
}
export async function updateProjectDates(db,user,projectId,body){
 const dates=projectDates(body),project=await db.prepare('SELECT id FROM projects WHERE id=? AND (?=\'admin\' OR created_by=?)').bind(projectId,user.role,user.id).first();
 if(!project||!['admin','creator'].includes(user.role))throw Object.assign(Error('Only the project owner or an administrator can edit these dates.'),{status:403});
 try{
  await db.batch([
   db.prepare("SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM project_campaigns WHERE project_id=? AND (starts_on<? OR ends_on>?)) THEN 1 ELSE json('Campaign out of range') END").bind(projectId,dates.starts_on,dates.ends_on),
   db.prepare('INSERT INTO project_dates(project_id,starts_on,ends_on) VALUES(?,?,?) ON CONFLICT(project_id) DO UPDATE SET starts_on=excluded.starts_on,ends_on=excluded.ends_on').bind(projectId,dates.starts_on,dates.ends_on),
  ]);
 }catch{throw Object.assign(Error('The dates were not saved. Keep all existing campaigns within the project dates.'),{status:409});}
 return dates;
}
