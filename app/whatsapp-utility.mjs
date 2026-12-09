import templates from './whatsapp-utility-templates.json' with {type:'json'};

export const utilityKind = 'meta-flight-utility';
export const utilityAccountId = '1465816745067184';
export const utilitySenderId = '1562145863638314';
const senderDisplayName = 'Spotlight Tz';
const graph = 'https://graph.facebook.com/v21.0/';
const language = 'en_US';
const prefix = 'spotlight-flight-utility:';
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const dateTime = new Intl.DateTimeFormat('en-GB', {dateStyle:'medium',timeStyle:'short',timeZone:'Africa/Dar_es_Salaam'});
const day = new Intl.DateTimeFormat('en-GB', {day:'numeric',month:'short',timeZone:'Africa/Dar_es_Salaam'});
const short = (value, fallback, max=140) =>
  [...(String(value ?? '').replace(/[\s\u0000-\u001f\u007f]+/gu,' ').trim() || fallback)].slice(0,max).join('');
const timestamp = value => Number(value)>0 && Number.isFinite(new Date(Number(value)).valueOf()) ? Number(value) : 0;
const date = value => timestamp(value) ? dateTime.format(timestamp(value))+' EAT' : 'Not set';

export function utilityFlight(details) {
  const base = [
    short(details.project,'Project'), short(details.location,'Location not recorded'), short(details.dimension,'Not recorded'),
    short(details.vendor,'Vendor not recorded'),
  ];
  const values = details.removedAt
    ? [...base,date(details.removedAt)]
    : [...base,date(details.startAt),
        Number(details.days)>0 ? Number(details.days)+' days' : 'Not set',date(details.endAt)];
  return {kind:utilityKind,senderId:utilitySenderId,template:details.removedAt?'deflighted':'flighted',values,
    photoAssetId:details.removedAt?0:Number(details.photoAssetId)||0};
}

export function utilityReminder(project, items) {
  const overdue=items.filter(row=>row.days<0).length;
  const due=items.filter(row=>row.days===0).length;
  const upcoming=items.length-overdue-due;
  const summary=items.slice(0,3).map(row=>{
    const dueText=row.days<0?` ${-row.days}d overdue`:row.days===0?' due today':` ${row.days}d remaining`;
    const expiry=timestamp(row.endAt)?day.format(timestamp(row.endAt)):'Date not set';
    return `${short(row.location,'Location not recorded',68)}: ${expiry} (${dueText.trim()})`;
  }).join('; ')+(items.length>3?`; ${items.length-3} more in Spotlight`:'');
  return {kind:utilityKind,senderId:utilitySenderId,template:overdue?'overdue':'expiry',
    values:[short(project,'Project'),...(overdue?[String(overdue)]:[]),String(due),String(upcoming),short(summary,'See Spotlight Flighting',335)]};
}

export function utilityImage(data) {
  if (typeof data!=='string' || data.length>7_000_000) return null;
  const match=/^data:(image\/(?:jpeg|png));base64,([a-z0-9+/=\s]+)$/i.exec(data);
  if(!match)return null;
  try{
    const decoded=atob(match[2]);
    if(decoded.length>5*1024*1024)return null;
    const mime=match[1].toLowerCase();
    if(mime==='image/jpeg'?!decoded.startsWith('\xff\xd8\xff'):!decoded.startsWith('\x89PNG\r\n\x1a\n'))return null;
    return {mime,bytes:Uint8Array.from(decoded,c=>c.charCodeAt(0))};
  }catch{return null;}
}

export function utilityPreview(payload) {
  return templates[payload.template]?.body.replace(/\{\{(\d+)\}\}/g,(_,position)=>payload.values[Number(position)-1])??'';
}

// Read-only lookups are shared within one queue drain, not across credentials or template changes.
export function utilityDispatcher({token,loadPhoto,network=fetch}) {
  const checks=new Map();
  const media=new Map();
  const ready = (path, transform) => {
    if(!checks.has(path))checks.set(path,(async()=>{
      const response=await network(graph+path,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(10000)});
      if(!response.ok)throw Error('Meta could not verify the sender or Utility template.');
      return transform(await response.json());
    })());
    return checks.get(path);
  };
  const approved = key => ready(utilityAccountId+'/message_templates?'+new URLSearchParams({
    name:templates[key].name, fields:'name,status,language,category,components',
  }), response=>response.data?.some(row=>
    row.name===templates[key].name && row.language===language && row.status==='APPROVED' && row.category==='UTILITY'
    && row.components?.some(component=>component.type==='BODY' && component.text===templates[key].body)
    && Boolean(row.components?.some(component=>component.type==='HEADER' && component.format==='IMAGE'))===Boolean(templates[key].image)));
  const upload = (projectId, assetId) => {
    const key=projectId+':'+assetId;
    if(!media.has(key))media.set(key,(async()=>{
      try{
        const image=utilityImage(await loadPhoto(projectId,assetId));
        if(!image)return '';
        const form=new FormData();
        form.set('messaging_product','whatsapp');
        form.set('type',image.mime);
        form.set('file',new Blob([image.bytes],{type:image.mime}),image.mime==='image/png'?'site.png':'site.jpg');
        const response=await network(graph+utilitySenderId+'/media',{
          method:'POST',headers:{Authorization:'Bearer '+token},body:form,signal:AbortSignal.timeout(12000)});
        const result=response.ok?await response.json():null;
        return /^\d{8,24}$/.test(result?.id??'')?result.id:'';
      }catch{return '';}
    })());
    return media.get(key);
  };
  return async job => {
    const payload=job.payload??{};
    let key=payload.template;
    const target=templates[key];
    const failed=(error,extra={})=>({sent:false,provider:'meta-utility',error,...extra});
    if(!token||payload.kind!==utilityKind||payload.senderId!==utilitySenderId||!Object.hasOwn(templates,key)
      || key==='flightedPhoto'||!uuid.test(job.id)||!/^[1-9]\d{7,14}$/.test(job.recipient)
      ||!Array.isArray(payload.values)||payload.values.length!==target.examples.length
      ||payload.values.some(value=>typeof value!=='string'||!value||/[\r\n\t]/.test(value)))
      return failed('WhatsApp Utility notification data or credentials are invalid.',{permanent:true});
    let mediaId='';
    try{
      const sender=await ready(utilitySenderId+'?fields=status,verified_name,name_status',result=>result);
      if(sender.status!=='CONNECTED'||sender.name_status!=='APPROVED'||sender.verified_name!==senderDisplayName)
        return failed(`Meta has not activated the approved ${senderDisplayName} sender name.`,{permanent:true});
      if(key==='flighted' && Number.isSafeInteger(payload.photoAssetId) && payload.photoAssetId>0) {
        // Failure before sending is safe to fall back from; a message with unknown delivery is not.
        if(await approved('flightedPhoto').catch(()=>false))mediaId=await upload(job.project_id,payload.photoAssetId);
        if(mediaId)key='flightedPhoto';
      }
      if(!mediaId && !await approved(key))
        return failed('Meta has not approved this exact template as Utility.',{permanent:true});
    }catch{return failed('Meta could not verify sender or template approval before sending.');}
    const components=[
      ...(mediaId?[{type:'header',parameters:[{type:'image',image:{id:mediaId}}]}]:[]),
      {type:'body',parameters:payload.values.map(text=>({type:'text',text}))},
    ];
    try{
      const response=await network(graph+utilitySenderId+'/messages',{method:'POST',signal:AbortSignal.timeout(20000),
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({
          messaging_product:'whatsapp',recipient_type:'individual',to:job.recipient,type:'template',
          biz_opaque_callback_data:prefix+job.id,template:{name:templates[key].name,language:{code:language},components},
        })});
      const data=await response.json();
      const id=data.messages?.[0]?.id;
      if(response.ok && typeof id==='string' && id.startsWith('wamid.'))return {sent:true,providerId:id,provider:'meta-utility',
        template:templates[key].name,providerStatus:data.messages[0].message_status??null};
      if(response.ok||response.status>=500)return failed('No reliable Meta acknowledgement; do not resend automatically.',{ambiguous:true});
      return failed(String(data.error?.message??'Meta rejected the Utility message.').slice(0,360),
        {permanent:response.status!==429,metaCode:data.error?.code});
    }catch{return failed('No reliable Meta acknowledgement; do not resend automatically.',{ambiguous:true});}
  };
}

export async function matchesUtilityReceipt(db,sender,status) {
  if(sender!==utilitySenderId)return false;
  const opaque=String(status.biz_opaque_callback_data??'');
  const id=opaque.startsWith(prefix)?opaque.slice(prefix.length):'';
  return Boolean(await db.prepare(`SELECT 1 FROM notification_jobs WHERE channel='whatsapp' AND recipient=?
    AND json_valid(payload) AND json_extract(payload,'$.kind')=? AND json_extract(payload,'$.senderId')=?
    AND (provider_id=? OR (id=? AND status='sending')) LIMIT 1`)
    .bind(String(status.recipient_id),utilityKind,sender,status.id,uuid.test(id)?id:'').first());
}
