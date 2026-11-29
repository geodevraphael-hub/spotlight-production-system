/** Bucket dense overview pins by world pixel so the grid stays stable while panning. */
export function mapOverview(assets,zoom,project,focusedIds){
 if(zoom>=14||assets.length<=300)return {singles:assets,clusters:[]};
 const buckets=new Map(),singles=[];
 for(const asset of assets){
  if(focusedIds.has(asset.id)){singles.push(asset);continue;}
  const {x,y}=project(asset);
  const key=`${zoom}:${Math.floor(x/48)}:${Math.floor(y/48)}`;
  const group=buckets.get(key);
  if(group)group.push(asset);else buckets.set(key,[asset]);
 }
 const clusters=[];
 for(const [key,group] of buckets){
  if(group.length===1){singles.push(group[0]);continue;}
  let minLat=Infinity,maxLat=-Infinity,minLng=Infinity,maxLng=-Infinity;
  for(const {lat,lng} of group){
   minLat=Math.min(minLat,lat);maxLat=Math.max(maxLat,lat);
   minLng=Math.min(minLng,lng);maxLng=Math.max(maxLng,lng);
  }
  clusters.push({key,count:group.length,bounds:[[minLat,minLng],[maxLat,maxLng]]});
 }
 return {singles,clusters};
}
