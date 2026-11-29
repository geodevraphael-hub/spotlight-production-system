import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {inventoryFilterGeography,geographyOptions,emptyGeoFilters,GEO_LEVELS} from '../app/inventory-workflow.mjs';
import {planningWorkspace,savePlanningWorkspace} from '../app/planning-store.mjs';
import {reportWorkspace,setupReports} from '../app/report-store.mjs';
import {mapOverview} from '../app/map-overview.mjs';
import {readInventoryGeography,setupLocationEvidence} from '../app/location-evidence.mjs';

function fixture(){
 const sql=new DatabaseSync(':memory:');
 sql.exec(`CREATE TABLE projects(id INTEGER PRIMARY KEY,name TEXT,project_type TEXT,share_code TEXT,share_protected INTEGER,created_by INTEGER);
 CREATE TABLE users(id INTEGER PRIMARY KEY,name TEXT);
 CREATE TABLE project_users(project_id INTEGER,user_id INTEGER);
 CREATE TABLE inventory(id INTEGER PRIMARY KEY,data TEXT,created_at INTEGER);
 CREATE TABLE inventory_projects(inventory_id INTEGER,project_id INTEGER,assigned_by INTEGER,assigned_at INTEGER,PRIMARY KEY(inventory_id,project_id));
 CREATE TABLE bookings(inventory_id,face,starts_on,ends_on,status);
 CREATE TABLE flight_schedules(asset_id,project_id,stage,flight_status,start_at,end_at);
 CREATE TABLE campaign_plans(id INTEGER PRIMARY KEY,project_id INTEGER,user_id INTEGER,name,data,note,updated_at);
 INSERT INTO projects VALUES(1,'Coastal','OOH','CODE',1,2),(2,'Central','OOH','CODE',1,2),(3,'Private','OOH','CODE',1,9);
 INSERT INTO users VALUES(1,'Admin'),(2,'Creator'),(9,'Other');INSERT INTO project_users VALUES(1,2),(2,2),(3,9);`);
 const db={prepare(query){let args=[];return {bind(...params){args=params;return this;},
  async all(){return {results:sql.prepare(query).all(...args)};},async first(){return sql.prepare(query).get(...args)||null;},
  async run(){const meta=sql.prepare(query).run(...args);return {meta:{...meta,last_row_id:Number(meta.lastInsertRowid)}};}};},
  async batch(writes){const result=[];for(const write of writes)result.push(await write.run());return result;}};
 const insert=sql.prepare('INSERT INTO inventory VALUES (?,?,?)');
 const photo='data:image/jpeg;base64,'+Buffer.alloc(64000,42).toString('base64');
 for(let id=1;id<=100;id++)insert.run(id,JSON.stringify({id,projectId:1,lat:-6.8,lng:39.2,street:`Road ${id}`,mediaType:'large-format',photoUrl:photo}),100);
 insert.run(101,JSON.stringify({id:101,projectId:3,lat:-6.8,lng:39.2,street:'Private road',mediaType:'large-format'}),100);
 sql.exec("INSERT INTO inventory_projects VALUES(1,1,2,0),(1,2,2,0);INSERT INTO flight_schedules VALUES(1,1,'flighted','flighted',1,2000)");
 return {db,sql};
}

test('planner and report reads replace image blobs without losing memberships, status, or access checks',async()=>{
 const {db,sql}=fixture(),user={id:2,role:'creator'};
 try{
  await setupReports(db);
  const regular=await planningWorkspace(db,user),compact=await planningWorkspace(db,user,true);
  const regularReport=await reportWorkspace(db,user,1),compactReport=await reportWorkspace(db,user,1,'',true);
  const bytes=data=>Buffer.byteLength(JSON.stringify(data));
  const sizes=[['planner',bytes(regular),bytes(compact)],['report',bytes(regularReport),bytes(compactReport)]];
  for(const [workspace,before,after] of sizes){
   assert.ok(after<before*.02,workspace);
   console.log(`${workspace}: ${before} → ${after} JSON bytes, 100 uploaded images`);
  }
  assert.equal(compact.inventory.length,100);
  assert.deepEqual(compact.inventory[0].projectIds,[2,1]);
  assert.match(compact.inventory[0].photoUrl,/inventory-image&id=1&uid=2/);
  assert.equal(compactReport.assets[0].status,'overdue');
  assert.match(compactReport.assets[0].photoUrl,/inventory-image&id=1&uid=2/);
  await assert.rejects(()=>reportWorkspace(db,user,3,'',true),{status:403});
 }finally{sql.close();}
});

test('saving a plan checks only the requested boards and refuses private assets or duplicate legacy IDs',async()=>{
 const {db,sql}=fixture(),user={id:2,role:'creator'},base={projectId:2,name:'Plan',data:{shortlist:[1,2]}};
 try{
  const first=await savePlanningWorkspace(db,user,base);
  assert.ok(first.id);
  await savePlanningWorkspace(db,user,{...base,id:first.id,name:'Updated plan'});
  assert.equal(sql.prepare('SELECT name FROM campaign_plans').get().name,'Updated plan');
  await assert.rejects(()=>savePlanningWorkspace(db,user,{...base,data:{shortlist:[1,101]}}),/no longer accessible/);
  sql.exec("UPDATE inventory SET data=json_set(data,'$.id',1) WHERE id=3");
  await assert.rejects(()=>savePlanningWorkspace(db,user,{...base,data:{shortlist:[1,3]}}),/duplicate legacy asset IDs/);
  await assert.rejects(()=>savePlanningWorkspace(db,user,{...base,projectId:1,data:{shortlist:[3]}}),/same legacy asset ID/);
 }finally{sql.close();}
});

test('dense overview groups pins without dropping assets or hiding focused pins',()=>{
 const assets=Array.from({length:4157},(_,id)=>({id,lat:-6.8+(id%11)*.001,lng:39.2+(id%17)*.001}));
 const group=mapOverview(assets,9,asset=>({x:asset.lng*200,y:asset.lat*200}),new Set([125]));
 assert.ok(group.clusters.length+group.singles.length<10);
 assert.equal(group.clusters.reduce((sum,entry)=>sum+entry.count,0)+group.singles.length,assets.length);
 assert.ok(group.singles.some(asset=>asset.id===125));
 assert.strictEqual(mapOverview(assets,14,()=>{throw Error('unneeded projection');},new Set()).singles,assets);
});

test('one-pass geography provides the same cascading options as individual level scans',()=>{
 const board={lat:-6.8,lng:39.2,locationAddress:{lat:-6.8,lng:39.2,status:'ready',region:'Dar es Salaam',district:'Ilala',council:'City Council',local:'Kivukoni',village:'A'}};
 const second={...board,locationAddress:{...board.locationAddress,region:'Mjini Magharibi',district:'Mjini'}};
 for(const filters of [emptyGeoFilters(),{...emptyGeoFilters(),region:'region:dar es salaam'},{...emptyGeoFilters(),district:'__missing__'}]){
  const {options}=inventoryFilterGeography([board,second],{},filters);
  for(const [level] of GEO_LEVELS)assert.deepEqual(options[level],geographyOptions([board,second],{},filters,level));
 }
});

test('location filter payloads are project-scoped and omit raw evidence',async()=>{
 const {db,sql}=fixture(),user={id:2,role:'creator'},now=Date.now();
 try{
  await setupLocationEvidence(db);
  const insert=sql.prepare('INSERT INTO planning_location_evidence VALUES (?,?,?,?,?,?)');
  for(const [id,lat,fetchedAt] of [[1,-6.8,now],[2,-6.7,now],[3,-6.8,now-8*86400000],[101,-6.8,now]]){
   insert.run(id,1000,lat,39.2,JSON.stringify({fetchedAt,coverageStatus:'full',demographics:{areas:[{name:'Kivukoni',key:'ward:1',level:'ward',verified:true}]},facts:{raw:'not needed'},notes:['not needed']}),fetchedAt);
  }
  const {evidence}=await readInventoryGeography(db,user,1);
  assert.deepEqual(Object.keys(evidence),['1']);
  assert.equal(evidence[1].demographics.areas[0].name,'Kivukoni');
  assert.equal('facts' in evidence[1],false);
  assert.deepEqual(Object.keys((await readInventoryGeography(db,user,2)).evidence),['1']);
  assert.deepEqual((await readInventoryGeography(db,user,3)).evidence,{});
 }finally{sql.close();}
});
