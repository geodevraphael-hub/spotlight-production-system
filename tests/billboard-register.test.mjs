import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {billboardRegisterQuality,registerProjectImport,setupBillboardRegister} from '../app/billboard-register.mjs';
import {billboardFlightHistory,otherActiveFlights} from '../app/flight-occupancy.mjs';
import {portfolioDashboard} from '../app/dashboard-data.mjs';
import {projectDates,projectDatesTable,updateProjectDates} from '../app/project-dates.mjs';
import {compareRegisterRecords,registerAudit,registerAuditDetail} from '../app/register-audit.mjs';

const admin={id:1,role:'admin'},creator={id:2,role:'creator'},viewer={id:7,role:'viewer'};
const board=(more={})=>({id:101,street:'Morocco Junction — Side A',owner:'Visible Media Ltd',mediaType:'large-format',lat:-6.79,lng:39.21,width:10,height:5,from:'Morocco',to:'Posta',...more});
async function fixture(t){
 const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());
 sql.exec(`CREATE TABLE inventory(id INTEGER PRIMARY KEY,source_id INTEGER,data TEXT,latitude REAL,longitude REAL,created_at INTEGER);
 CREATE TABLE inventory_projects(inventory_id INTEGER,project_id INTEGER,assigned_by INTEGER,assigned_at INTEGER,PRIMARY KEY(inventory_id,project_id));
 CREATE TABLE projects(id INTEGER PRIMARY KEY,name TEXT,created_by INTEGER);
 CREATE TABLE project_users(project_id INTEGER,user_id INTEGER);
 CREATE TABLE flight_schedules(project_id INTEGER,asset_id INTEGER,stage TEXT,flight_status TEXT,start_at INTEGER,end_at INTEGER,updated_at INTEGER);
 CREATE TABLE asset_activity(id INTEGER PRIMARY KEY,project_id INTEGER,asset_id INTEGER,created_at INTEGER,detail TEXT,event TEXT);
 CREATE TABLE project_campaigns(project_id INTEGER,starts_on TEXT,ends_on TEXT);
 INSERT INTO projects VALUES(1,'Private original campaign',1),(2,'Destination project',2),(3,'Another project',1);
 INSERT INTO project_users VALUES(2,2),(2,7);
 ${projectDatesTable};`);
 const db={prepare(query){let args=[];const p={bind(...values){args=values;return p;},async first(){return sql.prepare(query).get(...args)||null;},async all(){return {results:sql.prepare(query).all(...args)};},async run(){const stmt=sql.prepare(query);if(stmt.columns().length)return {results:stmt.all(...args)};return stmt.run(...args);}};return p;},async batch(statements){sql.exec('BEGIN');try{const results=[];for(const p of statements)results.push(await p.run());sql.exec('COMMIT');return results;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 await setupBillboardRegister(db);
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
 assert.deepEqual(visible,{schedules:[],changes:[],activeElsewhere:true});
 sql.prepare('INSERT INTO asset_activity(project_id,asset_id,created_at,detail) VALUES(1,101,?,?)').run(now,JSON.stringify({entity:'flight_schedules',before:{status:'unflighted'},after:{status:'flighted',startAt:now-90000000,endAt:now-5000}}));
 const full=await billboardFlightHistory(db,admin,id,2);
 assert.equal(full.schedules[0].project,'Private original campaign');assert.equal(full.changes[0].previousStatus,'unflighted');
 sql.exec("UPDATE flight_schedules SET flight_status='deflighted'");
 assert.equal((await otherActiveFlights(db,2)).size,0);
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
