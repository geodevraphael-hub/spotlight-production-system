export const connectivityTemplate='spotlight_delivery_check';
export const connectivityKind='meta-connectivity-test';
const templatesAllowed=new Set([connectivityTemplate,'hello_world']);
const referencePrefix='spotlight-whatsapp-test:';
const numericId=value=>typeof value==='string'&&/^\d{8,24}$/.test(value);
const uuid=value=>typeof value==='string'&&/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};

function digits(value){
 const s=String(value??'').trim();
 if(!/^[+\d(). \-]+$/.test(s))return '';
 const n=s.replace(/\D/g,'');
 if(/^0\d{9}$/.test(n))return '255'+n.slice(1);
 if(/^\d{9}$/.test(n))return '255'+n;
 return /^[1-9]\d{7,14}$/.test(n)?n:'';
}
export function connectivityRecipients(defaults,extra,defaultsOnly=false){
 const additional=digits(extra);
 if(!defaultsOnly&&!additional)fail(400,'Enter one valid test number.');
 return [...new Set(defaults.flatMap(row=>String(row.phones??'').split(/[,;\n]/).map(digits)).filter(Boolean).concat(defaultsOnly?[]:[additional]))].sort();
}
export function connectivityPayload(jobId,recipient,templateName=connectivityTemplate){
 if(!templatesAllowed.has(templateName))fail(400,'Invalid WhatsApp test template.');
 return {messaging_product:'whatsapp',recipient_type:'individual',to:recipient,type:'template',
  template:{name:templateName,language:{code:'en_US'}},biz_opaque_callback_data:referencePrefix+jobId};
}
const base='https://graph.facebook.com/v21.0/';
async function graph(token,path,network){
 const response=await network(base+path,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(12000)});
 if(!response.ok)fail(409,'Meta could not confirm the sender, webhook subscription, or approved test template.');
 return response.json();
}
export async function queueConnectivityTest({db,actor,body,token,network=fetch}){
 const {senderId,accountId,requestId}=body??{};
 const templateName=body?.templateName??connectivityTemplate;
 if(!numericId(senderId)||!numericId(accountId)||!uuid(requestId))fail(400,'Choose a WhatsApp sender and provide a batch reference.');
 if(!templatesAllowed.has(templateName))fail(400,'Choose an allowed WhatsApp test template.');
 if(!token)fail(409,'Meta WhatsApp is not configured.');
 const defaultRows=body.includeDefaults===true?(await db.prepare("SELECT phones FROM project_contacts WHERE project_id=0 AND phones<>''").all()).results:[];
 const recipients=connectivityRecipients(defaultRows,body.phone,body.defaultsOnly===true);
 if(!recipients.length||recipients.length>25)fail(400,'Select between 1 and 25 recipients for this test.');
 if(!Number.isSafeInteger(body.expectedCount)||body.expectedCount!==recipients.length)fail(409,'Default contact count changed. Review the recipient count before sending.');
 const eventKey=referencePrefix+requestId;
 const find=()=>db.prepare(`SELECT id,recipient,status,attempts,json_extract(payload,'$.senderId') sender,json_extract(payload,'$.templateName') template_name
  FROM notification_jobs WHERE event_key=? AND channel='whatsapp' ORDER BY recipient`).bind(eventKey).all();
 const replay=async()=>{
  const {results}=await find();
  if(!results.length)return null;
  if(results.length!==recipients.length||results.some((row,i)=>row.sender!==senderId||row.recipient!==recipients[i]||(row.template_name??connectivityTemplate)!==templateName))
   fail(409,'This batch reference is already in use.');
  return {count:results.length,items:results.map(({id,recipient,status,attempts})=>({id,ending:recipient.slice(-4),status,attempts}))};
 };
 const prior=await replay();if(prior)return prior;
 const [account,health,app,subs,templates]=await Promise.all([
  graph(token,accountId+'/phone_numbers?fields=id,status,code_verification_status',network),
  graph(token,senderId+'?fields=health_status',network),
  graph(token,'app?fields=id',network),
  graph(token,accountId+'/subscribed_apps',network),
  graph(token,accountId+'/message_templates?name='+templateName+'&fields=name,status,language,components',network),
 ]);
 if(!account.data?.some(row=>row.id===senderId&&row.status==='CONNECTED'&&row.code_verification_status==='VERIFIED')
  ||!['AVAILABLE','LIMITED'].includes(health.health_status?.can_send_message))
  fail(409,'Meta has not cleared this sender for WhatsApp messaging.');
 if(!app.id||!subs.data?.some(row=>(row.whatsapp_business_api_data?.id??row.id)===app.id
   &&(!row.override_callback_uri||row.override_callback_uri==='https://spotlight.co.tz/api/whatsapp/webhook')))
  fail(409,'The sender’s WhatsApp account is not subscribed to the Spotlight Meta app.');
 if(!templates.data?.some(t=>t.name===templateName&&t.language==='en_US'&&t.status==='APPROVED'
   &&t.components?.some(c=>c.type==='BODY')&&t.components.every(c=>
    (c.type==='BODY'||c.type==='FOOTER'||(c.type==='HEADER'&&c.format==='TEXT'))&&typeof c.text==='string'&&!c.text.includes('{{'))))
  fail(409,'Meta has not approved the selected template for a test without parameters.');
 const now=Date.now(),payload=JSON.stringify({kind:connectivityKind,senderId,templateName,requestedBy:actor.id,message:'Spotlight OOH WhatsApp delivery test: '+templateName});
 const subject='WhatsApp delivery test '+requestId.slice(0,8);
 const batch=JSON.stringify(recipients.map(recipient=>({id:crypto.randomUUID(),recipient})));
 // Freeze the entire recipient set on the first use. A replay cannot add jobs.
 await db.prepare(`INSERT INTO notification_jobs(id,project_id,event_key,channel,recipient,subject,payload,next_attempt_at,created_at,updated_at)
  SELECT json_extract(value,'$.id'),0,?,'whatsapp',json_extract(value,'$.recipient'),?,?,?, ?,? FROM json_each(?)
  WHERE NOT EXISTS(SELECT 1 FROM notification_jobs WHERE event_key=? AND channel='whatsapp')`).bind(eventKey,subject,payload,now,now,now,batch,eventKey).run();
 return replay();
}
export async function sendConnectivityTest(job,token,network=fetch){
 const {senderId,templateName=connectivityTemplate}=job.payload??{};
 if(!numericId(senderId)||!token||!templatesAllowed.has(templateName))return {sent:false,permanent:true,error:'Meta WhatsApp test sender or template is not configured.'};
 try{
  const response=await network(base+senderId+'/messages',{method:'POST',signal:AbortSignal.timeout(20000),
   headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(connectivityPayload(job.id,job.recipient,templateName))});
  const data=await response.json();
  const id=data.messages?.[0]?.id;
  if(response.ok&&typeof id==='string'&&id)return {sent:true,providerId:id,provider:'meta-template'};
  if(response.ok)return {sent:false,ambiguous:true,error:'Meta returned no message reference; do not resend automatically.'};
  return {sent:false,permanent:true,provider:'meta-template',providerStatus:response.status,metaCode:data.error?.code,
   error:'Meta rejected this test: '+String(data.error?.message??'unknown error').slice(0,360)};
 }catch{return {sent:false,ambiguous:true,error:'No reliable Meta acknowledgement; do not resend automatically.'};}
}
export async function matchesConnectivityReceipt(db,senderId,status){
 if(!numericId(senderId))return false;
 const opaque=String(status.biz_opaque_callback_data??'');
 const job=opaque.startsWith(referencePrefix)?opaque.slice(referencePrefix.length):'';
 return Boolean(await db.prepare(`SELECT 1 FROM notification_jobs WHERE channel='whatsapp' AND recipient=? AND
   json_valid(payload) AND json_extract(payload,'$.kind')=? AND json_extract(payload,'$.senderId')=? AND
   (provider_id=? OR (id=? AND status='sending')) LIMIT 1`)
   .bind(String(status.recipient_id),connectivityKind,senderId,status.id,uuid(job)?job:'').first());
}
