import { decisionSettings } from './planning-decision.mjs';
import { validCoordinates } from './operations-rules.mjs';
import { compactInventoryData } from './inventory-images.mjs';
import { inventoryMemberships, projectInventoryIds } from './project-inventory.mjs';
import {projectDates,insertProjectDates} from './project-dates.mjs';
const plannerRoles = new Set(['admin', 'creator', 'planner']);
export const mayPlan = user => plannerRoles.has(user?.role);
const access = `(?='admin' OR EXISTS (SELECT 1 FROM project_users pu WHERE pu.project_id=p.id AND pu.user_id=?))`;

/** Geography reads do not need image blobs, saved plans, prices or full asset JSON. */
export async function planningCoordinates(db,user,detailId=null,projectId=null){
 if(!mayPlan(user))throw Object.assign(new Error('Forbidden'),{status:403});
 const args=[...(detailId===null?[]:[detailId]),...(projectId===null?[]:[projectId,projectId,projectId]),user.role,user.id];
 return (await db.prepare(`SELECT i.id,json_extract(i.data,'$.lat') lat,json_extract(i.data,'$.lng') lng FROM inventory i
  WHERE ${detailId===null?'':'i.id=? AND '}
   ${projectId===null?'':`i.id IN (${projectInventoryIds}) AND `}
   EXISTS(SELECT 1 FROM projects p WHERE ${projectId===null?'':'p.id=? AND '}
   (EXISTS(SELECT 1 FROM inventory_projects ip WHERE ip.inventory_id=i.id AND ip.project_id=p.id) OR p.id=COALESCE(json_extract(i.data,'$.projectId'),1)) AND ${access})`).bind(...args).all()).results.filter(row=>validCoordinates(row.lat,row.lng));
}

function planRows(db,user,id=null){
  return db.prepare(`SELECT cp.*,u.name AS creator,p.name AS project_name FROM campaign_plans cp
    JOIN users u ON u.id=cp.user_id JOIN projects p ON p.id=cp.project_id
    WHERE ${access} AND (?='admin' OR cp.user_id=?) ${id===null?'':'AND cp.id=?'} ORDER BY cp.updated_at DESC`)
    .bind(user.role,user.id,user.role,user.id,...(id===null?[]:[id]));
}

/** @param {boolean} [compact] */
export async function planningWorkspace(db, user,compact=false) {
  if (!mayPlan(user)) throw Object.assign(new Error('Forbidden'), { status: 403 });
  const data=compact?compactInventoryData(user.id):'i.data';
  const [rows,plans]=await Promise.all([
    db.prepare(`WITH memberships AS (${inventoryMemberships})
      SELECT i.id AS inventory_id,${data} AS data, m.projects
      FROM (SELECT inventory_id,json_group_array(json_array(p.id,p.name) ORDER BY p.name,p.id) AS projects
        FROM memberships JOIN projects p ON p.id=project_id WHERE ${access} GROUP BY inventory_id) m
      JOIN inventory i ON i.id=m.inventory_id ORDER BY i.id`).bind(user.role,user.id).all(),
    planRows(db,user).all(),
  ]);
  const inventory = new Map();
  const legacy = new Map();
  for (const row of rows.results) {
    const item=JSON.parse(row.data),projects=JSON.parse(row.projects);
    if (!validCoordinates(item.lat,item.lng)) continue;
    const projectIds=projects.map(([id])=>id),projectNames=projects.map(([,name])=>name),originalAssetId=Number(item.id);
    inventory.set(row.inventory_id,{...item,id:row.inventory_id,inventoryDbId:row.inventory_id,
      originalAssetId,projectId:projectIds[0],projectIds,projectNames,projectName:projectNames.join(' · ')});
    for(const projectId of projectIds){
      const key=`${projectId}:${originalAssetId}`;
      legacy.set(key,legacy.has(key)?null:row.inventory_id);
    }
  }
  return { inventory:[...inventory.values()], plans:plans.results.map(plan => {
    const data = JSON.parse(plan.data);
    if (data.identity !== 'inventory-db') {
      const shortlist=[], costs={};
      for (const oldId of data.shortlist || []) {
        const match=legacy.get(`${plan.project_id}:${Number(oldId)}`);
        // Never guess when an older source ID is ambiguous.
        if (match!=null) { shortlist.push(match); costs[match]=data.costs?.[oldId] || {}; }
      }
      data.unresolvedCount=(data.shortlist || []).length-shortlist.length;
      data.shortlist=shortlist; data.costs=costs; data.identity='inventory-db';
    }
    return {...plan,data};
  }) };
}

export async function savePlanningWorkspace(db, user, body) {
  if (!mayPlan(user)) throw Object.assign(new Error('Forbidden'), {status:403});
  const fail = message => { throw Object.assign(new Error(message), {status:400}); };
  const name=String(body.name || '').trim();
  if (!name || name.length>200) fail('Enter a plan name of up to 200 characters.');
  const ids=body.data?.shortlist;
  if (!Array.isArray(ids) || !ids.length || ids.length>2000 || ids.some(id=>!Number.isSafeInteger(id)||id<=0) || new Set(ids).size!==ids.length) fail('Select between 1 and 2,000 unique billboards.');
  const [selectedRows,existing]=await Promise.all([
    db.prepare(`SELECT i.id,json_extract(i.data,'$.id') AS originalAssetId,
        json_extract(i.data,'$.lat') AS lat,json_extract(i.data,'$.lng') AS lng FROM inventory i
      WHERE i.id IN (SELECT value FROM json_each(?)) AND EXISTS(SELECT 1 FROM projects p WHERE
        (EXISTS(SELECT 1 FROM inventory_projects ip WHERE ip.inventory_id=i.id AND ip.project_id=p.id)
          OR p.id=COALESCE(json_extract(i.data,'$.projectId'),1)) AND ${access})`)
      .bind(JSON.stringify(ids),user.role,user.id).all(),
    body.id?planRows(db,user,Number(body.id)).first():null,
  ]);
  const available=new Map(selectedRows.results.filter(item=>validCoordinates(item.lat,item.lng)).map(item=>[item.id,item]));
  if (ids.some(id=>!available.has(id))) fail('Some selected billboards are no longer accessible. Refresh the inventory before saving.');
  const costs={};
  for (const id of ids) {
    costs[id]={};
    for (const category of ['rental','printing','transport','flighting']) {
      const value=body.data?.costs?.[id]?.[category] ?? '';
      if (typeof value!=='string' && typeof value!=='number') fail('Invalid plan price.');
      if (value!=='' && (String(value).trim()==='' || !Number.isFinite(Number(value)) || Number(value)<0)) fail('Prices must be zero or positive numbers.');
      costs[id][category]=String(value);
    }
  }
  if (body.id && !existing) throw Object.assign(new Error('Plan not found or not editable.'),{status:403});
  let projectId=Number(body.projectId);
  const newName=String(body.newProjectName || '').trim();
  const token=crypto.randomUUID().replaceAll('-','');
  const now=Date.now(), writes=[];
  if (newName) {
    if (!['admin','creator'].includes(user.role)) throw Object.assign(new Error('Only administrators and creators can create projects.'),{status:403});
    if (newName.length>200) fail('Project name must be at most 200 characters.');
    writes.push(db.prepare('INSERT INTO projects(name,project_type,share_token,share_code,created_by,created_at) VALUES(?,?,?,?,?,?)')
      .bind(newName,'Outdoor media',token,crypto.randomUUID().slice(0,8),user.id,now));
    const dates=projectDates(body,false);if(dates)writes.push(insertProjectDates(db,token,dates));
  } else {
    const project=await db.prepare(`SELECT p.id FROM projects p WHERE p.id=? AND ${access}`).bind(projectId,user.role,user.id).first();
    if (!project) throw Object.assign(new Error('Choose an accessible destination project.'),{status:403});
  }
  // Use the token in the same transaction, never a global last_insert_rowid.
  const target=newName ? '(SELECT id FROM projects WHERE share_token=?)' : '?';
  const targetValue=newName ? token : projectId;
  if (newName) writes.push(db.prepare(`INSERT INTO project_users(project_id,user_id) VALUES(${target},?)`).bind(targetValue,user.id));
  // Existing trackers use the original asset ID: reject collisions rather than merge unrelated boards.
  const originals=new Set(ids.map(id=>Number(available.get(id).originalAssetId)));
  if (originals.size!==ids.length) fail('Selected billboards contain duplicate legacy asset IDs. Resolve those inventory IDs before combining them in one project.');
  if (!newName) {
    const collision=await db.prepare(`SELECT 1 FROM inventory i WHERE i.id IN (${projectInventoryIds})
      AND CAST(json_extract(i.data,'$.id') AS INTEGER) IN (SELECT value FROM json_each(?))
      AND i.id NOT IN (SELECT value FROM json_each(?)) LIMIT 1`)
      .bind(projectId,projectId,JSON.stringify([...originals]),JSON.stringify(ids)).first();
    if(collision)fail('A different billboard in the destination project uses the same legacy asset ID.');
  }
  for (const id of ids) writes.push(db.prepare(`INSERT OR IGNORE INTO inventory_projects(inventory_id,project_id,assigned_by,assigned_at) VALUES(?,${target},?,?)`).bind(id,targetValue,user.id,now));
  let decision;
  try { decision=decisionSettings(body.data?.decision); } catch(error) { fail(error.message); }
  const data=JSON.stringify({identity:'inventory-db',shortlist:ids,costs,decision});
  if (existing) writes.push(db.prepare(`UPDATE campaign_plans SET project_id=${target},name=?,data=?,note=?,updated_at=? WHERE id=?`).bind(targetValue,name,data,String(body.note||''),now,existing.id));
  else writes.push(db.prepare(`INSERT INTO campaign_plans(project_id,user_id,name,data,note,updated_at) VALUES(${target},?,?,?,?,?)`).bind(targetValue,user.id,name,data,String(body.note||''),now));
  const results=await db.batch(writes);
  if (newName) projectId=Number((await db.prepare('SELECT id FROM projects WHERE share_token=?').bind(token).first()).id);
  return {id:existing?.id || Number(results.at(-1).meta.last_row_id),projectId};
}
