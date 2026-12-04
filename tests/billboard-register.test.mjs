import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {billboardRegisterQuality,registerProjectImport,setupBillboardRegister} from '../app/billboard-register.mjs';
import {billboardFlightHistory,otherActiveFlights} from '../app/flight-occupancy.mjs';
import {portfolioDashboard} from '../app/dashboard-data.mjs';
import {projectDates,projectDatesTable,updateProjectDates} from '../app/project-dates.mjs';
import {setupProjectTimeline,timelineFields,timelineJoins} from '../app/project-timeline.mjs';
import {centralInventory,centralProjectView} from '../app/central-map.mjs';
import {compareRegisterRecords,registerAudit,registerAuditDetail,decideRegisterMatch} from '../app/register-audit.mjs';
import {previewRegisterMerge,mergeRegisterMatch} from '../app/register-merge.mjs';
import {faceVerificationSchema,adminFaceVerification,assignFaceVerification,cancelFaceVerification,fieldFaceVerifications,submitFaceVerification,faceVerificationPhoto} from '../app/face-verification.mjs';

const admin={id:1,role:'admin'},creator={id:2,role:'creator'},viewer={id:7,role:'viewer'};
const board=(more={})=>({id:101,street:'Morocco Junction — Side A',owner:'Visible Media Ltd',mediaType:'large-format',lat:-6.79,lng:39.21,width:10,height:5,from:'Morocco',to:'Posta',...more});
async function fixture(t){
 const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());
 sql.exec(`CREATE TABLE inventory(id INTEGER PRIMARY KEY,source_id INTEGER,data TEXT,latitude REAL,longitude REAL,created_at INTEGER);
 CREATE TABLE inventory_projects(inventory_id INTEGER,project_id INTEGER,assigned_by INTEGER,assigned_at INTEGER,PRIMARY KEY(inventory_id,project_id));
 CREATE TABLE projects(id INTEGER PRIMARY KEY,name TEXT,created_by INTEGER);
 CREATE TABLE project_users(project_id INTEGER,user_id INTEGER);
 CREATE TABLE flight_schedules(project_id INTEGER,asset_id INTEGER,stage TEXT,flight_status TEXT,start_at INTEGER,end_at INTEGER,updated_at INTEGER);
 CREATE TABLE asset_activity(id INTEGER PRIMARY KEY,project_id INTEGER,asset_id INTEGER,created_at INTEGER,detail TEXT,event TEXT,actor_id INTEGER);
 CREATE TABLE project_campaigns(project_id INTEGER,starts_on TEXT,ends_on TEXT);
 INSERT INTO projects VALUES(1,'Private original campaign',1),(2,'Destination project',2),(3,'Another project',1);
 INSERT INTO project_users VALUES(2,2),(2,7);
 ${projectDatesTable};`);
 sql.exec('ALTER TABLE projects ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0');
 const db={prepare(query){let args=[];const p={bind(...values){args=values;return p;},async first(){return sql.prepare(query).get(...args)||null;},async all(){return {results:sql.prepare(query).all(...args)};},async run(){const stmt=sql.prepare(query);if(stmt.columns().length)return {results:stmt.all(...args)};const result=stmt.run(...args);return {meta:{changes:Number(result.changes),last_row_id:Number(result.lastInsertRowid)}};}};return p;},async batch(statements){sql.exec('BEGIN');try{const results=[];for(const p of statements)results.push(await p.run());sql.exec('COMMIT');return results;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 await setupBillboardRegister(db);
 await setupProjectTimeline(db);
 function add(data,projectId=1){
  return Number(sql.prepare('INSERT INTO inventory(source_id,data,latitude,longitude,created_at) VALUES(?,?,?,?,?)')
   .run(data.id,JSON.stringify({...data,projectId}),data.lat,data.lng,Date.now()).lastInsertRowid);
 }
 return {db,sql,add};
}

test('a linked billboard keeps its own identity, original attributes and other-project flight history',async t=>{
 const {db,sql,add}=await fixture(t);
 const id=add(board({registrationNumber:'TZ-101',photoUrl:'https://example.test/original.jpg'}));
 const now=Date.now();
 sql.prepare('INSERT INTO flight_schedules VALUES(?,?,?,?,?,?,?)').run(1,101,'flighted','flighted',now-90000000,now-5000,now);
 const row=board({id:888,owner:'visible media',registrationNumber:'tz101',photoUrl:'https://example.test/new.jpg',lng:39.210004});
 const {decisions:[proposed]}=await registerProjectImport(db,creator,2,[row],true);
 assert.equal(proposed.kind,'link');assert.equal(proposed.inventoryId,id);assert.equal(proposed.activeElsewhere,true);
 assert.deepEqual(await registerProjectImport(db,creator,2,[{...row,expectedInventoryId:id}]),{imported:1,created:0,linked:1,already:0,occupied:1,rejected:0});
 assert.equal(sql.prepare('SELECT count(*) total FROM inventory').get().total,1);
 assert.equal(sql.prepare("SELECT json_extract(data,'$.photoUrl') photo FROM inventory").get().photo,'https://example.test/original.jpg');
 assert.equal(sql.prepare('SELECT count(*) total FROM project_billboard_imports').get().total,1);
 assert.equal((await portfolioDashboard(db,admin)).total,1);
 const visible=await billboardFlightHistory(db,viewer,id,2);
 assert.deepEqual(visible.schedules,[]);assert.deepEqual(visible.changes,[]);assert.equal(visible.activeElsewhere,true);
 assert.deepEqual(visible.projectTimeline.map(p=>p.id),[2]);
 sql.prepare('INSERT INTO asset_activity(project_id,asset_id,created_at,detail) VALUES(1,101,?,?)').run(now,JSON.stringify({entity:'flight_schedules',before:{status:'unflighted'},after:{status:'flighted',startAt:now-90000000,endAt:now-5000}}));
 const full=await billboardFlightHistory(db,admin,id,2);
 assert.equal(full.schedules[0].project,'Private original campaign');assert.equal(full.changes[0].previousStatus,'unflighted');
 sql.exec("UPDATE flight_schedules SET flight_status='deflighted'");
 assert.equal((await otherActiveFlights(db,2)).size,0);
});

test('supplied timelines preserve all active flights, apply only to known projects, and rank the latest linked project',async t=>{
 const {db,sql,add}=await fixture(t);
 const created=Date.parse('2026-11-16T08:00:00+03:00'),now=Date.parse('2026-12-04T08:00:00+03:00');
 const names=[[5,'KZK-OOH-2026'],[24,'EAC BOND ARUSHA'],[25,'LIGI KUU'],[26,'25th EAC ANNIVESARY'],[27,'Samia Kalamu Awards'],[30,'LIGI KUU']];
 for(const [id,name] of names)sql.prepare('INSERT INTO projects(id,name,created_by,created_at) VALUES(?,?,1,?)').run(id,name,id===27?created:0);
 await setupProjectTimeline(db);await setupProjectTimeline(db);
 assert.deepEqual(sql.prepare('SELECT project_id FROM project_flight_windows ORDER BY project_id').all().map(r=>r.project_id),[5,24,25,26,27]);
 const id=add(board({}),25);
 sql.prepare('INSERT INTO inventory_projects VALUES(?,?,1,1)').run(id,27);
 sql.prepare('INSERT INTO inventory_projects VALUES(?,?,1,1)').run(id,5);
 sql.prepare('INSERT INTO project_users VALUES(27,7)').run();
 sql.prepare('INSERT INTO flight_schedules VALUES(?,?,?,?,?,?,?)').run(25,101,'flighted','flighted',created,now+86400000,created);
 sql.prepare('INSERT INTO flight_schedules VALUES(?,?,?,?,?,?,?)').run(27,101,'printing','unflighted',null,null,created);
 sql.prepare('INSERT INTO asset_activity(project_id,asset_id,created_at,detail) VALUES(26,101,?,?)').run(created,JSON.stringify({entity:'inventory_projects',before:{inventoryId:id}}));
 const scheduleBefore=sql.prepare('SELECT * FROM flight_schedules ORDER BY project_id').all();
 const data=await billboardFlightHistory(db,admin,id,27);
 assert.equal(data.latestProjectId,27);assert.equal(data.activeElsewhere,true);
 assert.deepEqual(data.projectTimeline.map(r=>[r.id,r.startsOn,r.endsOn,r.phase,r.linked]),[
  [27,null,null,'in-production',true],[25,'2026-09','2026-10-29','historical',true],
  [5,'2026-08-02','2026-08-14','historical',true],[26,'2024-11-01','2024-11-10','historical',false],
 ]);
 assert.equal(data.projectTimeline.find(r=>r.id===25).flightStatus,'flighted');
 const limited=await billboardFlightHistory(db,viewer,id,27);
 assert.deepEqual(limited.projectTimeline.map(p=>p.id),[27]);assert.equal(limited.activeElsewhere,true);
 const rows=sql.prepare(`SELECT i.id inventory_id,i.data,p.id project_id,p.name project_name,${timelineFields}
  FROM inventory i JOIN projects p ON p.id IN (5,25,27) ${timelineJoins}`).all();
 const central=centralInventory(rows,scheduleBefore);
 assert.equal(central[0].latestProjectId,27);
 assert.equal(centralProjectView(central,'all',now)[0].flightStatus,'flighted');
 assert.equal(centralProjectView(central,'27',now)[0].flightStatus,'unflighted');
 assert.deepEqual(sql.prepare('SELECT * FROM flight_schedules ORDER BY project_id').all(),scheduleBefore);
});

test('conflicting facing, ambiguous matches and repeated registration demand a review',async t=>{
 const {db,sql,add}=await fixture(t);
 add(board({id:101}));add(board({id:102,street:'Morocco Junction — Side B',from:'Posta',to:'Morocco'}));
 const uncertain=board({street:'Morocco Crossing',from:'Posta',to:'Morocco'});
 const {decisions:[candidate]}=await registerProjectImport(db,creator,2,[uncertain],true);
 assert.equal(candidate.kind,'review');assert.equal(candidate.candidates.length,2);
 await assert.rejects(registerProjectImport(db,creator,2,[uncertain]),/confirm the matching billboard/);
 const match=board({id:333});
 await assert.rejects(registerProjectImport(db,creator,2,[{...match,expectedKind:'new'}]),/match has changed/);
 const result=await registerProjectImport(db,creator,2,[{...uncertain,registerChoice:'distinct',expectedKind:'new'}]);
 assert.equal(result.created,1);
 const coded=board({registrationNumber:'KM-99',lat:-6.8});
 const {decisions}=await registerProjectImport(db,creator,2,[coded,{...coded,lat:-8}],true);
 assert.equal(decisions[1].kind,'duplicate');
 assert.equal(sql.prepare('SELECT count(*) total FROM inventory').get().total,3);
 add(board({id:104}));
 assert.equal((await billboardRegisterQuality(db)).flagged,1);
});

test('a 420-row import is atomic and portfolio categories are unique and role scoped',async t=>{
 const {db,sql,add}=await fixture(t);
 add(board({id:999,lat:-7,mediaType:'digital-screen'}),3);
 const items=Array.from({length:420},(_,index)=>board({street:'Independent location '+index,lat:-6+(index/1000),mediaType:index<418?'large-format':index===418?'lamp-post':'fabricated-banner'}));
 const saved=await registerProjectImport(db,creator,2,items);
 assert.equal(saved.created,420);
 sql.exec('INSERT INTO inventory_projects SELECT id,3,1,2 FROM inventory WHERE id=2');
 const all=await portfolioDashboard(db,admin),permitted=await portfolioDashboard(db,viewer);
 assert.deepEqual(all.types.map(value=>value.boards),[418,1,1,1]);
 assert.deepEqual(permitted.types.map(value=>value.boards),[418,0,1,1]);assert.equal(all.total,421);
 assert.equal(permitted.total,420);
 assert.equal(sql.prepare('SELECT count(DISTINCT source_id) total FROM inventory').get().total,421);
});

test('project dates validate real calendar days and cannot cut across campaigns',async t=>{
 const {db,sql}=await fixture(t);
 assert.throws(()=>projectDates({starts_on:'2026-11-31',ends_on:'2026-12-31'}),/valid start/);
 assert.throws(()=>projectDates({starts_on:'2027-01-01',ends_on:'2026-12-31'}),/before/);
 const dates={starts_on:'2026-12-01',ends_on:'2027-01-01'};
 await assert.rejects(updateProjectDates(db,viewer,2,dates),/project owner/);
 await updateProjectDates(db,creator,2,dates);
 sql.exec("INSERT INTO project_campaigns VALUES(2,'2026-12-05','2026-12-28')");
 await assert.rejects(updateProjectDates(db,creator,2,{...dates,ends_on:'2026-12-25'}),/existing campaigns/);
 assert.equal(sql.prepare('SELECT ends_on FROM project_dates WHERE project_id=2').get().ends_on,dates.ends_on);
});

test('duplicate review keeps different faces and adjacent lamp posts out, including 180° longitude wrap',()=>{
 const rows=[
  board({id:1,street:'Test Side A',lat:-6,lng:179.99998}),
  board({id:2,street:'Test Side A',lat:-6,lng:-179.99998}),
  board({id:3,street:'Test Side B',lat:-6,lng:-179.99998}),
  board({id:4,lat:-6,lng:39,mediaType:'lamp-post',street:'Test route'}),
  board({id:5,lat:-6,lng:39.00017,mediaType:'lamp-post',street:'Test route'}),
  board({id:6,lat:-6,lng:39.000001,mediaType:'lamp-post',street:'Test route'}),
  board({id:7,registrationNumber:'TZ-5',lat:-8,lng:39}),
  board({id:8,registrationNumber:'tz5',lat:-9,lng:39}),
  board({id:9,street:'Named loop',lat:null,lng:null,district:'Kinondoni'}),
  board({id:10,street:'Named loop',lat:-7,lng:39,district:'Kinondoni'}),
 ];
 const audit=compareRegisterRecords(rows);
 assert.equal(audit.scanned,10);
 assert.equal(audit.unlocated,1);
 assert.deepEqual(audit.pairs.map(({left,right,tier})=>[left,right,tier]),[
  [7,8,'conflict'],[1,2,'strong'],[4,6,'review'],[9,10,'review'],
 ]);
 assert.equal(audit.flaggedRecords,8);
});

test('admin audit returns matching vendors and projects; past links retain history but ambiguous histories do not leak across records',async t=>{
 const {db,sql,add}=await fixture(t);
 const first=add(board({id:777,district:'Kinondoni',registrationNumber:'SP-99'}));
 const second=add(board({id:778,district:'Kinondoni',registrationNumber:'SP99'}),2);
 const time=Date.now();
 sql.prepare('INSERT INTO inventory_projects VALUES(?,?,?,?)').run(first,3,1,time);
 sql.prepare('INSERT INTO flight_schedules VALUES(?,?,?,?,?,?,?)').run(1,777,'flighted','flighted',time-3000,time+5000,time);
 const activity=sql.prepare('INSERT INTO asset_activity(project_id,asset_id,created_at,detail,event) VALUES(?,?,?,?,?)');
 activity.run(2,777,time,JSON.stringify({entity:'inventory_projects',before:{inventoryId:first,projectName:'Destination project'}}),'Billboard removed from project');
 activity.run(2,777,time,JSON.stringify({entity:'flight_schedules',before:{status:'flighted',startAt:time-5000},after:{status:'deflighted'}}),'Flight schedule updated');
 await registerAudit(db,admin,{fresh:true});
 assert.equal(await registerAudit(db,viewer),null);
 assert.equal(await registerAuditDetail(db,viewer,first),null);
 const list=await registerAudit(db,admin,{query:'Visible Destination'});
 assert.equal(list.scanned,2);
 assert.equal(list.totalPairs,1);
 assert.equal(list.filtered,1);
 assert.deepEqual(list.pairs[0].left.projects.map(p=>p.id).sort(),[1,3]);
 assert.equal(list.pairs[0].right.id,second);
 assert.equal(list.pairs[0].right.vendor,'Visible Media Ltd');
 const detail=await registerAuditDetail(db,admin,first);
 assert.equal(detail.projects.find(p=>p.projectId===2).current,false);
 assert.equal(detail.events[0].status,'deflighted');
 assert.equal(detail.schedules[0].status,'flighted');
 assert.equal(detail.schedules[0].endAt,time+5000);
 add(board({id:777,street:'Different physical unit',lat:-7,lng:38}),2);
 const guarded=await registerAuditDetail(db,admin,first);
 assert.deepEqual(guarded.ambiguous,[2]);assert.equal(guarded.events.length,0);
 assert.equal((await registerAudit(db,admin)).scanned,3);
 assert.equal(sql.prepare('SELECT count(*) total FROM inventory').get().total,3);
 assert.equal(sql.prepare('SELECT count(*) total FROM asset_activity').get().total,2);
});

async function mergeFixture(t){
 const f=await fixture(t);
 f.sql.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY,role TEXT); INSERT INTO users VALUES(1,'admin');
  ALTER TABLE flight_schedules ADD COLUMN id INTEGER;
  ALTER TABLE flight_schedules ADD COLUMN duration_days INTEGER DEFAULT 14;
  ALTER TABLE flight_schedules ADD COLUMN reminder_days INTEGER DEFAULT 3;
  ALTER TABLE flight_schedules ADD COLUMN note TEXT DEFAULT '';
  ALTER TABLE flight_schedules ADD COLUMN last_notified_at INTEGER;
  ALTER TABLE flight_schedules ADD COLUMN created_by INTEGER DEFAULT 1;
  ALTER TABLE flight_schedules ADD COLUMN created_at INTEGER DEFAULT 400;
  CREATE UNIQUE INDEX unique_flight ON flight_schedules(project_id,asset_id);
  CREATE TABLE bookings(id INTEGER PRIMARY KEY,inventory_id INTEGER,project_id INTEGER,face INTEGER,starts_on TEXT,ends_on TEXT,status TEXT);
  CREATE TABLE actual_costs(id INTEGER PRIMARY KEY,inventory_id INTEGER,amount_minor INTEGER);
  CREATE TABLE validation_assignments(id INTEGER PRIMARY KEY,project_id INTEGER,asset_id INTEGER,assigned_to INTEGER,status TEXT,updated_at INTEGER,report TEXT,UNIQUE(project_id,asset_id,assigned_to));
  CREATE TABLE issue_tasks(id INTEGER PRIMARY KEY,asset_id INTEGER);
  CREATE TABLE notification_audit(id INTEGER PRIMARY KEY,asset_id INTEGER);
  CREATE TABLE notification_jobs(id INTEGER PRIMARY KEY,asset_id INTEGER);
  CREATE TABLE campaign_plans(id INTEGER PRIMARY KEY,project_id INTEGER,data TEXT,updated_at INTEGER);
  CREATE TABLE plans(user_id INTEGER PRIMARY KEY,data TEXT,updated_at INTEGER);
  ALTER TABLE project_campaigns ADD COLUMN id TEXT;
  ALTER TABLE project_campaigns ADD COLUMN asset_ids TEXT;
  ALTER TABLE project_campaigns ADD COLUMN version INTEGER DEFAULT 1;
  CREATE TABLE report_share_variants(token TEXT PRIMARY KEY,excluded_assets TEXT);
  CREATE TABLE shared_lamppost_photos(id INTEGER PRIMARY KEY,asset_ids TEXT);`);
 return f;
}
test('an approved match only merges with fresh typed confirmation and keeps links, original schedules, activity and operational references',async t=>{
 const {db,sql,add}=await mergeFixture(t);
 const keep=add(board({id:700,faces:2,registrationNumber:'KM-99',photoUrl:'https://example.test/kept.jpg'}));
 const retire=add(board({id:701,faces:2,registrationNumber:'KM99',lng:39.21001,photoUrl:'https://example.test/retired.jpg'}),2);
 const pair={leftId:keep,rightId:retire,version:0};
 let review=await decideRegisterMatch(db,admin,{...pair,decision:'dismissed'});
 assert.equal((await registerAudit(db,admin)).totalPairs,0);
 assert.equal((await registerAudit(db,admin,{state:'dismissed'})).totalPairs,1);
 await assert.rejects(previewRegisterMerge(db,admin,{...pair,version:review.version,keepId:keep}),/Approve this match/);
 review=await decideRegisterMatch(db,admin,{...pair,version:review.version,decision:'pending'});
 review=await decideRegisterMatch(db,admin,{...pair,version:review.version,decision:'approved'});
 const selection={...pair,version:review.version,keepId:keep};
 assert.equal(sql.prepare('SELECT COUNT(*) n FROM inventory').get().n,2);
 assert.equal((await registerAudit(db,admin,{state:'approved'})).pairs[0].decision.state,'approved');
 await assert.rejects(previewRegisterMerge(db,viewer,selection),/Only administrators/);
 const now=Date.now();
 const addFlight=sql.prepare('INSERT INTO flight_schedules(id,project_id,asset_id,stage,flight_status,start_at,end_at,updated_at,last_notified_at) VALUES(?,?,?,?,?,?,?,?,?)');
 addFlight.run(1,1,700,'removed','deflighted',now-5000,now-1000,now-500,now);
 addFlight.run(2,1,701,'flighted','flighted',now-3000,now+10000,now-200,null);
 addFlight.run(3,2,701,'flighted','flighted',now-3000,now+10000,now-100,null);
 sql.prepare('INSERT INTO inventory_projects VALUES(?,?,?,?)').run(retire,3,1,100);
 const refs=[
  ['INSERT INTO actual_costs VALUES(1,?,876)',[retire]],['INSERT INTO notification_audit VALUES(1,701)',[]],
  ['INSERT INTO notification_jobs VALUES(1,701)',[]],['INSERT INTO issue_tasks VALUES(1,701)',[]],
  ["INSERT INTO validation_assignments VALUES(1,2,701,9,'ok',1,?)",[JSON.stringify({inventoryId:retire,photo:'evidence'})]],
  ["INSERT INTO bookings VALUES(1,?,2,1,'2020-01-01','2020-02-01','reserved')",[retire]],
  ["INSERT INTO project_campaigns(id,project_id,asset_ids) VALUES('campaign',2,?)",[JSON.stringify([keep,retire])]],
  ["INSERT INTO report_share_variants VALUES('report',?)",[JSON.stringify([retire])]],
  ["INSERT INTO shared_lamppost_photos VALUES(1,?)",[JSON.stringify([retire])]],
  ["INSERT INTO campaign_plans VALUES(1,2,?,1)",[JSON.stringify({identity:'inventory-db',shortlist:[retire],costs:{[retire]:{rental:990}}})]],
  ["INSERT INTO plans VALUES(1,?,1)",[JSON.stringify({shortlist:[701],costs:{701:{rental:990}}})]],
  ["INSERT INTO asset_activity(project_id,asset_id,created_at,detail,event) VALUES(2,701,?,?,'Flight schedule updated')",
   [now,JSON.stringify({entity:'flight_schedules',before:{status:'unflighted'},after:{status:'flighted',startAt:now-3000}})]],
 ];
 for(const [query,params] of refs)sql.prepare(query).run(...params);
 const preview=await previewRegisterMerge(db,admin,selection);
 assert.deepEqual(preview.blockers,[]);assert.equal(preview.addedProjects,2);assert.equal(preview.archivedSchedules.length,1);
 const confirmation={...selection,confirmation:`MERGE ${keep}`,fingerprint:preview.fingerprint,requestId:crypto.randomUUID()};
 await assert.rejects(mergeRegisterMatch(db,admin,{...confirmation,confirmation:'yes'}),/exact confirmation/);
 sql.exec("UPDATE flight_schedules SET note='Changed after preview' WHERE id=3");
 await assert.rejects(mergeRegisterMatch(db,admin,confirmation),/Preview the merge again/);
 const refreshed=await previewRegisterMerge(db,admin,selection);
 const request={...confirmation,fingerprint:refreshed.fingerprint};
 const result=await mergeRegisterMatch(db,admin,request);
 assert.deepEqual(await mergeRegisterMatch(db,admin,request),result);
 assert.equal(sql.prepare('SELECT COUNT(*) n FROM inventory').get().n,1);
 assert.equal(JSON.parse(sql.prepare('SELECT data FROM inventory').get().data).photoUrl,'https://example.test/kept.jpg');
 assert.equal(JSON.parse(sql.prepare('SELECT retired_record FROM billboard_merge_archive').get().retired_record).data.photoUrl,'https://example.test/retired.jpg');
 assert.deepEqual(sql.prepare('SELECT project_id FROM inventory_projects ORDER BY project_id').all().map(row=>row.project_id),[2,3]);
 assert.equal(sql.prepare('SELECT COUNT(*) n FROM flight_schedules WHERE asset_id=700').get().n,2);
 assert.equal(sql.prepare('SELECT last_notified_at FROM flight_schedules WHERE id=2').get().last_notified_at,now);
 for(const table of ['issue_tasks','validation_assignments','notification_audit','notification_jobs'])assert.equal(sql.prepare(`SELECT asset_id FROM ${table}`).get().asset_id,700,table);
 for(const table of ['actual_costs','bookings'])assert.equal(sql.prepare(`SELECT inventory_id FROM ${table}`).get().inventory_id,keep,table);
 assert.deepEqual(JSON.parse(sql.prepare('SELECT asset_ids FROM project_campaigns').get().asset_ids),[keep]);
 assert.deepEqual(JSON.parse(sql.prepare('SELECT excluded_assets FROM report_share_variants').get().excluded_assets),[keep]);
 assert.deepEqual(JSON.parse(sql.prepare('SELECT data FROM campaign_plans').get().data).shortlist,[keep]);
 assert.deepEqual(JSON.parse(sql.prepare('SELECT data FROM plans').get().data).shortlist,[700]);
 assert.equal(sql.prepare('SELECT original_asset_id FROM billboard_merge_activity_origins').get().original_asset_id,701);
 assert.equal((await registerAuditDetail(db,admin,keep)).archivedSchedules[0].status,'deflighted');
 assert.equal((await billboardFlightHistory(db,admin,keep,2)).changes[0].status,'flighted');
 assert.equal((await registerAudit(db,admin,{state:'merged'})).pairs[0].decision.keepId,keep);
});

test('merge preview identifies conflicting active flight schedules without changing inventory',async t=>{
 const {db,sql,add}=await mergeFixture(t);
 const first=add(board({id:901}));
 const second=add(board({id:902,lng:39.21001}));
 const review=await decideRegisterMatch(db,admin,{leftId:first,rightId:second,version:0,decision:'approved'});
 sql.exec(`INSERT INTO flight_schedules(id,project_id,asset_id,stage,flight_status,start_at,end_at,updated_at)
 VALUES(1,1,901,'flighted','flighted',100,200,300),(2,1,902,'flighted','flighted',100,250,400)`);
 const selection={leftId:first,rightId:second,version:review.version,keepId:first};
 const preview=await previewRegisterMerge(db,admin,selection);
 assert.match(preview.blockers[0],/Conflicting active flight/);
 await assert.rejects(mergeRegisterMatch(db,admin,{...selection,confirmation:`MERGE ${first}`,fingerprint:preview.fingerprint,requestId:crypto.randomUUID()}),/Conflicting active flight/);
 assert.equal(sql.prepare('SELECT COUNT(*) n FROM inventory').get().n,2);
 assert.equal(sql.prepare('SELECT COUNT(*) n FROM billboard_merge_archive').get().n,0);
});

const field={id:41,role:'field_user'},otherField={id:42,role:'field_user'};
const facePhotoA='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jpbsAAAAASUVORK5CYII=';
const facePhotoB='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
async function faceFixture(t){
 const f=await fixture(t);
 f.sql.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY,name TEXT,email TEXT,role TEXT);
  INSERT INTO users VALUES(1,'Review Admin','review@example.test','admin'),(41,'Field One','one@example.test','field_user'),
  (42,'Field Two','two@example.test','field_user');INSERT INTO projects(id,name,created_by) VALUES(5,'KZK-OOH-2026',1)`);
 await f.db.batch(faceVerificationSchema(f.db));
 return f;
}

test('admin assigns a cross-project face check; only the assigned user can upload evidence and it never changes the review or register',async t=>{
 const {db,sql,add}=await faceFixture(t);
 const leftId=add(board({id:841})),rightId=add(board({id:842,lng:39.21001}),2);
 const input={leftId,rightId,assignedTo:field.id,instructions:'Photograph the traffic approach.',requestId:crypto.randomUUID()};
 await assert.rejects(assignFaceVerification(db,creator,input),/Only administrators/);
 const first=await assignFaceVerification(db,admin,input);
 assert.deepEqual(await assignFaceVerification(db,admin,input),first);
 await assert.rejects(assignFaceVerification(db,admin,{...input,requestId:crypto.randomUUID()}),/already has an open/);
 assert.equal((await adminFaceVerification(db,admin,input)).tasks[0].assignee,'Field One');
 assert.equal((await fieldFaceVerifications(db,field)).tasks[0].records[1].projects[0].name,'Destination project');
 assert.equal((await fieldFaceVerifications(db,otherField)).tasks.length,0);
 const data={id:first.id,outcome:'same_face',submissionId:crypto.randomUUID(),evidence:[
  {recordId:leftId,faceLabel:'Exit toward Arusha',placementId:'AV-204A',photo:facePhotoA},
  {recordId:rightId,faceLabel:'Exit toward Arusha',placementId:'AV204-A',photo:facePhotoB},
 ]};
 await assert.rejects(submitFaceVerification(db,otherField,data),/not available/);
 await assert.rejects(submitFaceVerification(db,field,{...data,evidence:[data.evidence[0],{...data.evidence[1],photo:facePhotoA}]}),/two separate photos/);
 await assert.rejects(submitFaceVerification(db,field,{...data,evidence:[data.evidence[0],{...data.evidence[1],placementId:'AV-204B'}]}),/placement IDs differ/);
 await assert.rejects(submitFaceVerification(db,field,{...data,evidence:[data.evidence[0],{...data.evidence[1],photo:'data:image/png;base64,AAAA'}]}),/not a supported image/);
 assert.deepEqual(await submitFaceVerification(db,field,data),{ok:true});
 assert.deepEqual(await submitFaceVerification(db,field,data),{ok:true,replayed:true});
 const review=await adminFaceVerification(db,admin,input);
 assert.equal(review.tasks[0].status,'submitted');assert.equal(review.tasks[0].evidence[0].placementId,'AV-204A');
 assert.ok(!Object.hasOwn(review.tasks[0].evidence[0],'photo_data'));
 assert.equal((await faceVerificationPhoto(db,admin,first.id,leftId)).headers.get('Content-Type'),'image/png');
 assert.equal(await faceVerificationPhoto(db,otherField,first.id,leftId),null);
 assert.equal(await faceVerificationPhoto(db,creator,first.id,leftId),null);
 await assert.rejects(cancelFaceVerification(db,admin,first.id),/Only open/);
 assert.equal(sql.prepare('SELECT COUNT(*) n FROM inventory').get().n,2);
 assert.equal(sql.prepare('SELECT COUNT(*) n FROM billboard_merge_archive').get().n,0);
 assert.equal(sql.prepare('SELECT COUNT(*) n FROM register_match_reviews').get().n,0);
});

test('KZK and same-project pairs are excluded; verified previous project links remain in scope and open checks can be cancelled',async t=>{
 const {db,sql,add}=await faceFixture(t);
 const leftId=add(board({id:941})),sameId=add(board({id:942,lng:39.21001})),kzkId=add(board({id:943,lng:39.21001}),5);
 const make=rightId=>({leftId,rightId,assignedTo:field.id,requestId:crypto.randomUUID()});
 await assert.rejects(assignFaceVerification(db,admin,make(sameId)),/different projects/);
 await assert.rejects(assignFaceVerification(db,admin,make(kzkId)),/KZK is excluded/);
 const detached=add(board({id:944}),0);
 sql.prepare('INSERT INTO asset_activity(project_id,asset_id,created_at,detail) VALUES(2,944,1,?)')
  .run(JSON.stringify({entity:'inventory_projects',before:{inventoryId:detached,projectName:'Destination project'}}));
 const {id}=await assignFaceVerification(db,admin,make(detached));
 assert.deepEqual((await fieldFaceVerifications(db,field)).tasks[0].records[1].projects,[{name:'Destination project',current:false}]);
 await cancelFaceVerification(db,admin,id);
 assert.equal((await fieldFaceVerifications(db,field)).tasks.length,0);
 const {id:reassigned}=await assignFaceVerification(db,admin,{...make(detached),assignedTo:otherField.id});
 await submitFaceVerification(db,otherField,{id:reassigned,outcome:'uncertain',submissionId:crypto.randomUUID(),
  notes:'Vendor has not supplied face IDs.',evidence:[
   {recordId:leftId,faceLabel:'Approach toward the roundabout',missingReason:'No visible plate',photo:facePhotoA},
   {recordId:detached,faceLabel:'Approach from Njiro',missingReason:'Waiting for vendor',photo:facePhotoB},
  ]});
 assert.equal((await adminFaceVerification(db,admin,make(detached))).tasks[0].evidence[1].placementId,null);
});
