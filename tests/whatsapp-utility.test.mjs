import test from 'node:test';
import assert from 'node:assert/strict';
import specs from '../app/whatsapp-utility-templates.json' with {type:'json'};
import {utilityDispatcher,utilityFlight,utilityPreview,utilityReminder,utilityImage,utilitySenderId,utilityAccountId,matchesUtilityReceipt} from '../app/whatsapp-utility.mjs';

const province='2026-12-09T06:00:00Z';
const duration=Date.parse('2026-12-23T06:00:00Z');
const fixture={project:'Airport Road',location:'Terminal Gate\nMjini',dimension:'6 × 3 m',vendor:'Example Media',
  startAt:Date.parse(province),endAt:duration,days:14,photoAssetId:65};
const job=(payload=utilityFlight(fixture))=>({id:'d074c00f-51b3-4af8-8532-f68d6168b6fe',project_id:15,recipient:'255700000002',payload});
const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==';
const mock=({sender='APPROVED',senderName='Spotlight Tz',category='UTILITY',photoStatus='APPROVED',uploadFails=false,sendFails=false}={})=>{
 const record={messages:[],uploads:0};
 const network=async (url,options)=>{
   const path=new URL(url);
   assert.equal(path.hostname,'graph.facebook.com');
   if(path.pathname.endsWith(utilitySenderId))return Response.json({status:'CONNECTED',name_status:sender,verified_name:senderName});
   if(path.pathname.endsWith('/message_templates')){
     assert.match(path.pathname,new RegExp(utilityAccountId));
     const item=Object.values(specs).find(spec=>spec.name===path.searchParams.get('name'));
     return Response.json({data:[{name:item.name,language:'en_US',status:item.image?photoStatus:'APPROVED',
       category,components:[{type:'BODY',text:item.body},...(item.image?[{type:'HEADER',format:'IMAGE'}]:[])]}]});
   }
   if(path.pathname.endsWith('/media')){
     record.uploads++;
     assert.equal(options.body.get('file').type,'image/png');
     return uploadFails?Response.json({error:{}},{status:400}):Response.json({id:'12345678912'});
   }
   assert.match(path.pathname,new RegExp(utilitySenderId+'/messages$'));
   record.messages.push(JSON.parse(options.body));
   return sendFails?Response.json({error:{message:'Transport failure'}},{status:503}):
     Response.json({messages:[{id:'wamid.local-fixture',message_status:'accepted'}]});
 };
 return {record,network};
};

test('flight, removal and grouped due reminders render operational data with safe parameters',()=>{
 const flight=utilityFlight(fixture);
 assert.match(utilityPreview(flight),/Terminal Gate Mjini.*6 × 3 m.*Example Media.*09:00 EAT.*14 days.*23 Dec 2026/s);
 assert.equal(utilityFlight({...fixture,removedAt:duration}).template,'deflighted');
 assert.match(utilityPreview(utilityFlight({...fixture,removedAt:duration})),/was deflighted on 23 Dec/);
 assert.equal(utilityReminder(fixture.project,[{location:'Gate',days:0,endAt:duration}]).template,'expiry');
 const rows=Array.from({length:6},(_,i)=>({location:'Long project location '.repeat(10),days:i-2,endAt:duration}));
 const digest=utilityReminder(fixture.project,rows);
 assert.equal(digest.template,'overdue');
 assert.deepEqual(digest.values.slice(1,4),['2','1','3']);
 assert.match(utilityPreview(digest),/3 more in Spotlight/);
 for(const spec of Object.values(specs))assert.deepEqual([...spec.body.matchAll(/\{\{(\d+)\}\}/g)].map(m=>Number(m[1])),
   spec.examples.map((_,i)=>i+1));
});

test('unapproved name and Marketing category block Utility sends with no fallback',async()=>{
 for(const state of [{sender:'PENDING_REVIEW'},{sender:'AVAILABLE_WITHOUT_REVIEW'},{senderName:'Spotlight OOH'},{category:'MARKETING'}]){
   const {record,network}=mock(state);
   const result=await utilityDispatcher({token:'fake',loadPhoto:()=>image,network})(job());
   assert.equal(result.sent,false); assert.equal(result.permanent,true);
   assert.equal(record.messages.length,0); assert.equal(record.uploads,0);
 }
});

test('one image template message carries a private upload ID and no private URL; reuse media within the batch',async()=>{
 const {record,network}=mock();
 const send=utilityDispatcher({token:'fake',loadPhoto:async (project,asset)=>{
   assert.equal(project,15); assert.equal(asset,65); return image;
 },network});
 assert.equal((await send(job())).providerId,'wamid.local-fixture');
 await send({...job(),recipient:'255700000003'});
 assert.equal(record.uploads,1); assert.equal(record.messages.length,2);
 assert.equal(record.messages[0].template.name,specs.flightedPhoto.name);
 assert.deepEqual(record.messages[0].template.components[0],{type:'header',parameters:[{type:'image',image:{id:'12345678912'}}]});
 assert.equal(record.messages[0].biz_opaque_callback_data,'spotlight-flight-utility:'+job().id);
});

test('no photo or no approved image variant sends exactly one approved text confirmation',async()=>{
 for(const [state,photo] of [[{},'https://drive.google.com/private'],[{photoStatus:'PENDING'},image],[{uploadFails:true},image]]){
   const {record,network}=mock(state);
   assert.equal((await utilityDispatcher({token:'fake',loadPhoto:()=>photo,network})(job())).sent,true);
   assert.equal(record.messages.length,1);
   assert.equal(record.messages[0].template.name,specs.flighted.name);
   assert.equal(record.messages[0].template.components.length,1);
 }
 assert.equal(utilityImage('data:image/jpeg;base64,YWJj'),null);
});

test('ambiguous sends do not trigger a second WhatsApp message',async()=>{
 const {record,network}=mock({sendFails:true});
 const result=await utilityDispatcher({token:'fake',loadPhoto:()=>image,network})(job());
 assert.equal(result.ambiguous,true);
 assert.equal(record.messages.length,1);
});

test('Utility receipts match the selected sender, recipient, and provider or in-flight job',async()=>{
 const row=job();
 const db={prepare(sql){
   assert.match(sql,/status='sending'/);
   return {bind(recipient,kind,sender,provider,request){return {async first(){
     return recipient===row.recipient && kind===row.payload.kind && sender===utilitySenderId
       && (provider==='wamid.known' || request===row.id)?{accepted:1}:null;
   }};}};
 }};
 const payload={recipient_id:row.recipient,id:'wamid.early',biz_opaque_callback_data:'spotlight-flight-utility:'+row.id};
 assert.equal(await matchesUtilityReceipt(db,utilitySenderId,payload),true);
 assert.equal(await matchesUtilityReceipt(db,'1111111111',payload),false);
 assert.equal(await matchesUtilityReceipt(db,utilitySenderId,{...payload,recipient_id:'255700000099'}),false);
 assert.equal(await matchesUtilityReceipt(db,utilitySenderId,{...payload,biz_opaque_callback_data:''}),false);
 assert.equal(await matchesUtilityReceipt(db,utilitySenderId,{...payload,id:'wamid.known',biz_opaque_callback_data:''}),true);
});
