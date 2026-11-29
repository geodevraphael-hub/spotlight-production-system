/** Keep each physical asset once, whether it has a legacy owner or an explicit membership. */
export const projectInventoryIds = `SELECT inventory_id FROM inventory_projects WHERE project_id=?
 UNION SELECT id FROM inventory WHERE COALESCE(json_extract(data,'$.projectId'),1)=?`;

/** All project links, deduplicating the legacy and explicit link to the same project. */
export const inventoryMemberships = `SELECT inventory_id,project_id FROM inventory_projects
 UNION SELECT id,COALESCE(json_extract(data,'$.projectId'),1) FROM inventory`;
