import { runwayCostReconciliation } from './runway-cost-reconciliation';
import { imageProductionOperations } from './image-production-operations';
import { characterSpeechOperations } from './character-speech-operations';
import { productionBudgetOperation } from './production-budget';
import { audioReviewOperations, narrationAlignmentOperations } from './audio-review-operations';
import { videoBatchOperations } from './video-batch-operations';
import { assemblyOperations } from './assembly-operations';
import { videoReviewOperations } from './video-review-operations';
import { linkRunwayCharacterOperation } from './link-runway-character';
import { runwayCharacterOperations } from './runway-character-operations';
import { brandCharacterOperations } from './brand-character-operations';
import { runwayStartOperations } from './runway-start-operation';
import { videoTestOperations } from './video-test-operations';
import { episodeBriefOperations } from './episode-brief-operations';
import { videoApprovalOperations } from './video-approval-operations';
import { mediaRecoveryOperations } from './media-recovery-operations';
import { brandKitOperations } from './brand-kit-operations';
import { linkImportedPublication } from "@/lib/social/publication-link";
import { validateHistoryArgs, validateHistoryLink } from "@/lib/social/history-reconciliation";
import {campaignOperations} from './campaigns';
import {campaignChangeRequest} from '@/lib/campaigns/client';
import {createActionLog} from '@/lib/actions/action-log';
import { prisma } from '@/lib/prisma';
import { contentOpsTools, executeContentOpsTool } from '@/lib/ai/tools';
import { requestEditorialApproval, decideEditorialApproval, revokeEditorialApproval, getEditorialApprovalHistory } from '@/lib/approvals/editorial-approvals';
import { listEditorialActivity } from '@/lib/editorial/record-history';
import { createEngine, McpError, type Operation } from './engine';

const reads = new Set(['list_content','list_blogs','list_schedule_entries','get_dashboard_summary','list_assets',
 'recommend_assets_for_content','list_brand_profiles','get_brand_profile','list_campaigns',
 'list_connected_accounts','list_published_posts','get_top_performing_posts','get_performance_insights',
 'get_meta_publishing_readiness','list_automations','get_automation_health','list_content_plans','get_quality_summary','get_production_status']);
const writes = new Set(['create_content','update_content','create_blog','update_blog','create_schedule_entry',
 'update_schedule_entry','upsert_brand_profile','create_content_plan','add_content_plan_item','promote_content_plan_item',
 'update_video_brief','add_editorial_comment','resolve_editorial_comment','queue_video_generation','set_plan_media_budget']);
const models: Record<string,string> = {content:'content',blog:'blog',schedule:'contentSchedule',plan:'contentPlan',
 plan_item:'contentPlanItem',variant:'contentVariant',brand:'brandProfile',asset:'asset',video_brief:'videoBrief'};
const targetModels: Record<string,string> = {content:'content',blog:'blog',schedule:'contentSchedule',content_plan:'contentPlan',
 content_plan_item:'contentPlanItem',content_variant:'contentVariant'};
const objectSchema=(properties:any,required:string[]=[])=>({type:'object',properties,required,additionalProperties:false});
const string={type:'string'};
async function actor(id:string) {
  // A separate non-login identity; never overwrite or elevate an existing human/Atlas account.
  const clerkUserId=`mcp:${id}`;
  const access=await prisma.userAccess.upsert({where:{clerkUserId},update:{},create:{clerkUserId,
    email:'chatgpt-content-service@internal.ixara.tech',fullName:'ChatGPT — Ixara Content',role:'admin',approvalStatus:'approved'}});
  if(access.role!=='admin'||access.approvalStatus!=='approved')throw new McpError(403,'The Content MCP actor is disabled.');
  return access;
}
async function snapshot(name:string,args:any,tx:any) {
  const mapping: Record<string,[string,string]>={update_content:['content','id'],update_blog:['blog','id'],
    update_schedule_entry:['contentSchedule','id'],add_content_plan_item:['contentPlan','planId'],
    promote_content_plan_item:['contentPlanItem','planItemId'],set_plan_media_budget:['contentPlan','planId'],
    resolve_editorial_comment:['editorialComment','commentId']};
  const target=mapping[name];
  const record=target&&args[target[1]]?await tx[target[0]].findUniqueOrThrow({where:{id:args[target[1]]}}):null;
  // Brand defaults are inputs to the saved preview too.
  const brand=args.brand??record?.brand;
  const profile=brand?await tx.brandProfile.findFirst({where:{brandName:{equals:brand,mode:'insensitive'}}}):null;
  const brands=name==='upsert_brand_profile'?await tx.brandProfile.findMany({orderBy:{id:'asc'}}):null;
  const video=['update_video_brief','queue_video_generation'].includes(name)?await tx.videoBrief.findUniqueOrThrow({where:{planItemId:args.planItemId},include:{shots:true,planItem:{include:{plan:true}}}}):null;
  const reference=name==='queue_video_generation'?await tx.brandKitReference.findMany({where:{assetId:{in:[args.referenceAssetId,...(args.additionalReferenceAssetIds??[])]}},include:{asset:true,brandProfile:true},orderBy:{id:'asc'}}):null;
  const jobs=name==='queue_video_generation'?await tx.mediaGenerationJob.findMany({where:{targetType:'video_shot',targetId:args.shotId},orderBy:{id:'asc'}}):null;
  const history = name === "update_schedule_entry" && (args.publishedPostId !== undefined || args.historyNote !== undefined) ? {
    posts: await tx.publishedPost.findMany({ where: { scheduleId: args.id }, orderBy: { id: "asc" } }),
    evidence: args.publishedPostId ? await tx.publishedPost.findUniqueOrThrow({ where: { id: args.publishedPostId }, include: { content: { select: { brand: true } }, blog: { select: { brand: true } }, connectedAccount: { select: { externalAccountId: true, brandName: true, brandProfile: { select: { brandName: true } } } } } }) : null,
  } : null;
  return {record,profile,brands,video,history,reference,jobs};
}
async function guard(name:string,args:any,tx:any) {
  if (name === "update_schedule_entry" && (args.publishedPostId !== undefined || args.historyNote !== undefined)) {
    validateHistoryArgs(args);
    const schedule = await tx.contentSchedule.findUniqueOrThrow({ where: { id: args.id }, include: { publishedPosts: { select: { id: true } } } });
    if (schedule.status !== "published") throw new McpError(409, "Historical reconciliation requires an already-published schedule.");
    if (args.publishedPostId) {
      const post = await tx.publishedPost.findUniqueOrThrow({ where: { id: args.publishedPostId }, include: { content: { select: { brand: true } }, blog: { select: { brand: true } }, connectedAccount: { select: { externalAccountId: true, brandName: true, brandProfile: { select: { brandName: true } } } } } });
      validateHistoryLink(schedule, post);
    }
    return;
  }
  const forbidden=new Set(['approved','ready','published','queued','generating','completed']);
  const inspect=(value:any)=>{if(value&&typeof value==='object')for(const [key,v] of Object.entries(value)){
    if(key==='status'&&typeof v==='string'&&forbidden.has(v))throw new McpError(403,'Use the dedicated approval/production workflow for this status.');
    if(v&&typeof v==='object')inspect(v);
  }};inspect(args);
  if(name==='update_video_brief'){const brief=await tx.videoBrief.findUniqueOrThrow({where:{planItemId:args.planItemId}});if(forbidden.has(brief.status))throw new McpError(409,'Return the video brief to review before editing.');}
  const map:Record<string,string>={update_content:'content',update_blog:'blog',update_schedule_entry:'contentSchedule',update_video_brief:'videoBrief'};
  if(map[name]&&args.id){const row=await tx[map[name]].findUniqueOrThrow({where:{id:args.id}});
    if(forbidden.has(row.status))throw new McpError(409,'Revoke approval or return this record to review before editing.');}
}
const operations:Operation[]=(contentOpsTools as any[]).flatMap(def=>{
 const f=def.function;if(!reads.has(f.name)&&!writes.has(f.name))return [];
 const mutating=writes.has(f.name);
 return [{name:f.name,description:f.description,inputSchema:f.parameters,scope:`ixara-content:${mutating?'write':'read'}`,mutating,
   guard:mutating?(args:any,tx:any)=>guard(f.name,args,tx):undefined,
   snapshot:mutating?(args:any,tx:any)=>snapshot(f.name,args,tx):undefined,
   run:async(args:any,access:any)=>executeContentOpsTool(f.name,{...args,...('limit' in (f.parameters.properties||{})?{limit:Math.min(Math.max(Number(args.limit)||30,1),f.name === "list_published_posts" ? 500 : 100)}:{})},{access})}];
});
operations.push(...characterSpeechOperations, linkRunwayCharacterOperation, ...runwayCharacterOperations, ...brandCharacterOperations, ...brandKitOperations, ...mediaRecoveryOperations, ...videoApprovalOperations, ...videoTestOperations, ...runwayStartOperations);
operations.push(productionBudgetOperation);
operations.push(runwayCostReconciliation);
operations.push(...audioReviewOperations,...narrationAlignmentOperations);
operations.push(...videoBatchOperations);
operations.push(...assemblyOperations);
operations.push(...imageProductionOperations);
operations.push(...episodeBriefOperations);
operations.push(...videoReviewOperations);
operations.push({name:'get_video_brief_for_plan_item',description:'Read a video brief and its shots by plan item ID.',inputSchema:objectSchema({planItemId:string},['planItemId']),scope:'ixara-content:read',mutating:false,
 run:async args=>prisma.videoBrief.findUniqueOrThrow({where:{planItemId:args.planItemId},include:{shots:{orderBy:{sortOrder:'asc'}}}})});
operations.push({name:'get_record',description:'Read a complete Content record, blog, plan, variant, brand, asset or video brief.',
 inputSchema:objectSchema({entity:{type:'string',enum:Object.keys(models)},id:string},['entity','id']),scope:'ixara-content:read',mutating:false,
 run:async args=>(prisma as any)[models[args.entity]].findUniqueOrThrow({where:{id:args.id},
 ...(args.entity==='plan'?{include:{items:true}}:args.entity==='video_brief'?{include:{shots:true}}:args.entity==='brand'?{include:{kitReferences:{include:{asset:{select:{id:true,title:true,fileUrl:true,mimeType:true}}}}}}:{})})});
const targetSchema=objectSchema({type:{type:'string',enum:Object.keys(targetModels)},id:string,comment:string},['type','id']);
operations.push({name:'get_editorial_activity',description:'Read editorial comments, versions and approvals.',
 inputSchema:targetSchema,scope:'ixara-content:read',mutating:false,
 run:async args=>({activity:await listEditorialActivity(args.type,args.id),approvals:await getEditorialApprovalHistory(args)})});
for(const name of ['request_editorial_approval','revoke_editorial_approval'])operations.push({name,
 description:name==='request_editorial_approval'?'Request editorial approval.':'Revoke approval and restore the existing review workflow.',inputSchema:targetSchema,
 scope:'ixara-content:approve',mutating:true,snapshot:async(args,tx)=>({record:await tx[targetModels[args.type]].findUniqueOrThrow({where:{id:args.id}}),approvals:await tx.editorialApproval.findMany({where:{targetType:args.type,targetId:args.id},orderBy:{id:'asc'}})}),
 run:async(args,access)=>name==='request_editorial_approval'?requestEditorialApproval({...args,access}):revokeEditorialApproval({...args,access})});
operations.push({name:'decide_editorial_approval',description:'Approve or reject an editorial request using the existing readiness and quality gates.',
 inputSchema:objectSchema({approvalId:string,decision:{type:'string',enum:['approved','rejected']},comment:string},['approvalId','decision']),
 scope:'ixara-content:approve',mutating:true,snapshot:async(args,tx)=>{const approval=await tx.editorialApproval.findUniqueOrThrow({where:{id:args.approvalId}});return {approval,record:await tx[targetModels[approval.targetType]].findUniqueOrThrow({where:{id:approval.targetId}})};},
 run:async(args,access)=>decideEditorialApproval({...args,access})});
operations.push(...campaignOperations({request:campaignChangeRequest,log:createActionLog,links:async campaign=>{
 const name=campaign.campaign_name;
 const [content,schedule,plans,items,assets]=await Promise.all([
  prisma.content.findMany({where:{campaignName:name},select:{id:true,title:true},take:100}),
  prisma.contentSchedule.findMany({where:{campaignName:name},select:{id:true},take:100}),
  prisma.contentPlan.findMany({where:{campaignName:name},select:{id:true},take:100}),
  prisma.contentPlanItem.findMany({where:{campaignName:name},select:{id:true},take:100}),
  prisma.campaignAsset.findMany({where:{campaignId:campaign.campaign_id},select:{assetId:true,role:true},take:100}),
 ]);return {content,schedule,plans,plan_items:items,assets,reference_note:'Content references currently use campaign names; campaign asset links use IDs.'};
}}));
operations.push({name:'link_imported_publication',description:'Link an imported provider post to same-brand editorial content and create published calendar history from provider evidence. Does not publish. Idempotent for the same post/content.',
 inputSchema:objectSchema({publishedPostId:string,contentId:string,scheduleId:string,variantLabel:string},['publishedPostId','contentId']),scope:'ixara-content:write',mutating:true,
 snapshot:async(args,tx)=>({post:await tx.publishedPost.findUniqueOrThrow({where:{id:args.publishedPostId}}),content:await tx.content.findUniqueOrThrow({where:{id:args.contentId}}),schedule:args.scheduleId?await tx.contentSchedule.findUniqueOrThrow({where:{id:args.scheduleId},include:{publishedPosts:true}}):null}),
 run:async(args,access)=>linkImportedPublication(args,access.id)});

 // Editorial calendar operations use the same transactional preview/apply engine.
const calendarFilters = {brand:string,channel:string,status:string,startDate:string,endDate:string,limit:{type:'integer'},offset:{type:'integer'}};
function calendarDate(value:string) {
 const date=new Date(value);
 if(!Number.isFinite(date.getTime()))throw new McpError(400,'Invalid calendar date.');
 return date;
}
operations.push({name:'list_calendar_entries',description:'Read a filtered, paginated calendar. End date is exclusive. Includes linked content IDs for reconciliation.',
 inputSchema:objectSchema(calendarFilters),scope:'ixara-content:read',mutating:false,
 run:async args=>{
 const where:any={};
 if(args.brand)where.brand={equals:args.brand,mode:'insensitive'};
 if(args.channel)where.channel={equals:args.channel,mode:'insensitive'};
 if(args.status)where.status=args.status;
 if(args.startDate||args.endDate)where.scheduledFor={...(args.startDate?{gte:calendarDate(args.startDate)}:{}),...(args.endDate?{lt:calendarDate(args.endDate)}:{})};
 const limit=Math.min(100,Math.max(1,args.limit??50)),offset=Math.max(0,args.offset??0);
 const [total,items]=await Promise.all([prisma.contentSchedule.count({where}),prisma.contentSchedule.findMany({where,skip:offset,take:limit,orderBy:[{scheduledFor:'asc'},{id:'asc'}],include:{content:{select:{id:true,title:true,brand:true}},blog:{select:{id:true,title:true}}}})]);
 return {total,items,nextOffset:offset+items.length<total?offset+items.length:null};
 }});
const planFields={title:string,brief:string,objective:string,targetAudience:string,keyMessage:string,callToAction:string,tone:string,channel:string,scheduledFor:string,campaignName:string,assetRequest:string};
operations.push({name:'update_content_plan_item',description:'Edit an unapproved content plan item without changing its linked content or assets.',
 inputSchema:objectSchema({id:string,...planFields},['id']),scope:'ixara-content:write',mutating:true,
 snapshot:async(args,tx)=>tx.contentPlanItem.findUniqueOrThrow({where:{id:args.id}}),
 guard:async(args,tx)=>{const row=await tx.contentPlanItem.findUniqueOrThrow({where:{id:args.id},include:{plan:true}});if(!['planned','blocked'].includes(row.status)||!['draft','review'].includes(row.plan.status))throw new McpError(409,'Only unapproved plan items in draft or review plans can be edited.');},
 run:async(args,access)=>{const {id,scheduledFor,...fields}=args;const before=await prisma.contentPlanItem.findUniqueOrThrow({where:{id}});const after=await prisma.contentPlanItem.update({where:{id},data:{...fields,...(scheduledFor!==undefined?{scheduledFor:calendarDate(scheduledFor)}:{})}});await createActionLog({userId:access.id,actionType:'update',targetType:'content_plan_item',targetId:id,summary:'MCP edited plan item',beforeData:before,afterData:after,source:'ai'});return after;}});
const scheduleFields={scheduledFor:string,channel:string,platformAccount:string,brand:string,campaignName:string,notes:string};
const batchItem=objectSchema({id:string,contentId:string,blogId:string,...scheduleFields},['scheduledFor']);
operations.push({name:'bulk_edit_calendar',description:'Atomically create planned entries or reschedule existing planned entries (maximum 40). Does not approve or publish. Duplicate linked content/channel/time is rejected.',
 inputSchema:objectSchema({entries:{type:'array',maxItems:40,items:batchItem}},['entries']),scope:'ixara-content:write',mutating:true,
 guard:async(args,tx)=>{const seen=new Set<string>();if(!args.entries.length)throw new McpError(400,'Entries required.');for(const entry of args.entries){calendarDate(entry.scheduledFor);if(entry.id){if(seen.has(entry.id))throw new McpError(400,'Duplicate schedule ID.');seen.add(entry.id);const row=await tx.contentSchedule.findUniqueOrThrow({where:{id:entry.id}});if(row.status!=='planned')throw new McpError(409,'Only planned entries may be rescheduled.');if(entry.contentId||entry.blogId||entry.brand)throw new McpError(400,'Existing content and brand cannot be replaced in a batch.');}else if(Boolean(entry.contentId)===Boolean(entry.blogId)||!entry.channel||!entry.brand)throw new McpError(400,'New entries require exactly one content or blog ID, channel and brand.');}},
 snapshot:async(args,tx)=>Promise.all(args.entries.map(async(e:any)=>({row:e.id?await tx.contentSchedule.findUniqueOrThrow({where:{id:e.id}}):null,content:e.contentId?await tx.content.findUniqueOrThrow({where:{id:e.contentId}}):null,blog:e.blogId?await tx.blog.findUniqueOrThrow({where:{id:e.blogId}}):null}))),
 run:async(args,access)=>{const results=[];for(const entry of args.entries){const before=entry.id?await prisma.contentSchedule.findUniqueOrThrow({where:{id:entry.id}}):null;const contentId=before?.contentId??entry.contentId,blogId=before?.blogId??entry.blogId,channel=entry.channel??before?.channel;const scheduledFor=calendarDate(entry.scheduledFor);
 const duplicate=await prisma.contentSchedule.findFirst({where:{...(entry.id?{id:{not:entry.id}}:{}),status:{not:'cancelled'},scheduledFor,channel,...(contentId?{contentId}:{blogId})}});if(duplicate)throw new McpError(409,'Duplicate calendar entry: '+duplicate.id);
 results.push(await executeContentOpsTool(entry.id?'update_schedule_entry':'create_schedule_entry',{...entry,...(!entry.id?{status:'planned'}:{})},{access}));}return {count:results.length,results};}
});

const scopes=['ixara-content:read',...(process.env.IXARA_MCP_WRITE_ENABLED==='true'?['ixara-content:write','ixara-content:approve']:[])];
export const handleMcp=createEngine(prisma,operations,{name:'Ixara Content',scopes,actor});
