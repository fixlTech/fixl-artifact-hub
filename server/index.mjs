import express from 'express';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {Store,HttpError,fail,hashToken} from './store.mjs';
import {createWebAuth,configureGoogle} from './web-auth.mjs';
import {z,ZodError} from 'zod';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {createMcp} from './mcp.mjs';
import * as features from './features.mjs';
import {configureOAuth,oauthConnections,revokeConnection} from './oauth.mjs';
import {handleChat} from './chat.mjs';
import {createAi} from './ai.mjs';
import {aiInput,isTrusted} from './ai-context.mjs';
import {refine,applyProposal,discardProposal} from './refine.mjs';
import {friendlyError} from './ai-loop.mjs';
import {ProviderError} from './ai-providers.mjs';
import * as collab from './collab.mjs';
import * as shares from './shares.mjs';
import * as grants from './grants.mjs';
import * as gh from './github.mjs';
import {createLimiter} from './ratelimit.mjs';
const ROOT=resolve(fileURLToPath(new URL('..',import.meta.url)));
// Inline scripts/styles stay allowed because sandboxed document previews are srcdoc frames that inherit this policy.
const APP_CSP="default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
export function createApp(store,{demo=true,secureCookie=false,allowedOrigins=['http://127.0.0.1:5173','http://localhost:5173','http://127.0.0.1:5050','http://localhost:5050'],github={},oauthOptions=null,webhookSecret=null,workerEnabled=false,trustProxy=null,jwtSecret,google={},allowSelfRegistration=false,allowEmployeeProjects=false,allowEmployeePublish=false,ai={}}={}){
 const app=express();app.disable('x-powered-by');if(trustProxy)app.set('trust proxy',trustProxy);app.post('/webhooks/github',express.raw({type:'application/json',limit:'1mb'}),(req,res)=>res.json(features.webhook(store,req.body,req.headers,webhookSecret)));app.use(['/api/login','/api/register','/api/auth/refresh','/api/logout'],express.json({limit:'16kb'}));app.use((req,res,next)=>{res.set({'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Permissions-Policy':'camera=(), microphone=(), geolocation=()',...(secureCookie?{'Strict-Transport-Security':'max-age=31536000'}:{})});if(req.path.startsWith('/api')||req.path==='/mcp')res.set('Cache-Control','no-store');const origin=req.get('origin');const oauthFlow=req.path==='/mcp'||req.path==='/oauth/consent'||['/token','/register','/revoke','/authorize'].includes(req.path)||req.path.startsWith('/.well-known/');if(origin&&!allowedOrigins.includes(origin)&&!oauthFlow)return res.status(403).json({error:'Origin not allowed'});next()});
 const aiSvc=ai.service||createAi(store,ai);
 const web=createWebAuth(store,{jwtSecret,secureCookie,demo});
 const bearer=req=>req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
 const auth=async(req,res,next)=>{const t=bearer(req);req.user=t?store.authToken(t):await web.authenticate(req);if(!req.user)return next(new HttpError(401,'Sign in required'));if(t){const p=req.originalUrl.split('?')[0],m=req.method;const allowed=(m==='GET'&&(p==='/api/me'||/^\/api\/projects(?:\/[^/]+(?:\/repositories(?:\/[^/]+\/snapshots)?)?)?$/.test(p)||/^\/api\/artifacts(?:\/[^/]+(?:\/versions\/[^/]+)?)?$/.test(p)))||(m==='POST'&&(/^\/api\/artifacts$/.test(p)||/^\/api\/artifacts\/[^/]+\/drafts$/.test(p)||/^\/api\/artifacts\/[^/]+\/versions\/[^/]+\/submit$/.test(p)))||(m==='PUT'&&/^\/api\/artifacts\/[^/]+\/versions\/[^/]+$/.test(p))||(m==='GET'&&/^\/api\/artifacts\/[^/]+\/versions\/[^/]+\/comments$/.test(p))||(m==='POST'&&/^\/api\/artifacts\/[^/]+\/versions\/[^/]+\/(?:comments|recall|restore)$/.test(p))||(m==='PATCH'&&/^\/api\/artifacts\/[^/]+\/versions\/[^/]+$/.test(p));if(!allowed)return next(new HttpError(403,'Integration token cannot perform this action'));}next()};
 const manager=(req,res,next)=>{store.manager(req.user);next()};
 const oauth=oauthOptions?configureOAuth(app,store,{identify:req=>web.authenticate(req),...oauthOptions}):null;
 const loginLimiter=createLimiter({limit:15,windowMs:60000}),registerLimiter=createLimiter({limit:5,windowMs:300000}),shareLimiter=createLimiter({limit:60,windowMs:60000}),accessLimiter=createLimiter({limit:30,windowMs:60000});
 const googleConfig=configureGoogle(app,store,web,{...google,secureCookie,allowSelfRegistration});
 app.get('/api/health',(_,res)=>res.json({status:'ok',demo,googleEnabled:!!googleConfig,googleStartUrl:googleConfig?.startUrl||null,selfRegistration:allowSelfRegistration,employeeProjects:allowEmployeeProjects,employeePublish:allowEmployeePublish,aiChat:aiSvc.available()}));
 app.post('/api/auth/refresh',async(req,res)=>res.json(await web.refresh(req,res)));
 app.post('/api/logout',async(req,res)=>{await web.logout(req,res);res.json({ok:true})});
 if(!googleConfig)app.get('/api/auth/google/start',(_,res)=>res.status(503).json({error:'Google sign-in is not configured'}));
 app.post('/api/login',async(req,res)=>{const key=req.ip;if(!loginLimiter.hit(key))fail(429,'Too many attempts. Try again in one minute.');const {email,password}=z.object({email:z.string().email().max(200),password:z.string().min(1).max(200)}).parse(req.body);const {user,token}=await store.loginAsync(email,password);loginLimiter.reset(key);res.json(await web.issue(res,user,token))});
 // Public self-registration (opt-in via ALLOW_SELF_REGISTRATION). Always creates an employee; roles and project access remain manager-controlled.
 app.post('/api/register',async(req,res)=>{if(!allowSelfRegistration)fail(403,'Self-registration is disabled');const key=req.ip;if(!registerLimiter.hit(key))fail(429,'Too many sign-up attempts. Try again later.');const {name,email,password}=z.object({name:z.string().trim().min(1).max(100),email:z.string().email().max(200),password:z.string().min(12).max(200)}).parse(req.body);store.addUser({name,email,role:'employee',password});const {user,token}=await store.loginAsync(email,password);registerLimiter.reset(key);res.status(201).json(await web.issue(res,user,token))});
  app.get('/api/shared/:token',(req,res)=>{if(!shareLimiter.hit(req.ip))fail(429,'Too many requests. Try again in a minute.');const doc=shares.resolve(store,req.params.token);res.set('X-Robots-Tag','noindex, nofollow');res.set('Cache-Control','no-store');res.json(doc)});
 app.use('/api',auth);
 app.use('/api',express.json({limit:'6mb'}));
 app.post('/api/chat',(req,res,next)=>handleChat(req,res,{ai:aiSvc,store}).catch(next));
 // ----- In-app AI: status for everyone, settings for managers, "Refine with AI" proposals for anyone who can edit -----
 app.get('/api/ai/status',(req,res)=>{const out={available:aiSvc.available(),models:aiSvc.models().map(({ref,label,provider})=>({ref,label,provider})),defaultModel:aiSvc.defaultRef()};const id=typeof req.query.artifactId==='string'?req.query.artifactId:null;if(id){const a=store.artifact(req.user,id),pol=aiSvc.projectPolicy(a.project_id);out.artifact={enabled:pol.enabled,pinnedModel:pol.model?{ref:pol.model,label:aiSvc.find(pol.model)?.label||pol.model}:null}}res.json(out)});
 app.get('/api/ai/settings',manager,(req,res)=>{const pol=aiSvc.projectPolicies();res.json({config:aiSvc.publicConfig(),usage:aiSvc.usageReport(),models:aiSvc.models().map(({ref,label,provider})=>({ref,label,provider})),projects:store.all('SELECT id,name FROM projects WHERE deleted IS NULL ORDER BY name').map(p=>({...p,...(pol[p.id]||{enabled:true,model:null})}))})});
 app.put('/api/ai/settings',manager,(req,res)=>{const config=aiSvc.saveConfig(req.body);store.log(req.user,null,null,'ai_settings_changed','AI settings updated');res.json({config,models:aiSvc.models().map(({ref,label,provider})=>({ref,label,provider}))})});
 app.post('/api/ai/settings/test',manager,async(req,res)=>{const ref=z.object({model:z.string().max(250)}).parse(req.body).model;try{const r=await aiSvc.test(ref);const m=aiSvc.find(ref);aiSvc.record({userId:req.user.id,kind:'test',provider:m.providerId,model:m.model,usage:r.usage});res.json(r)}catch(e){if(!(e instanceof ProviderError))throw e;console.error('AI test failed:',String(e.status||''),String(e.message).slice(0,300));res.status(200).json({ok:false,error:friendlyError(e)})}});
 app.put('/api/ai/projects/:id',manager,(req,res)=>{const d=z.object({enabled:z.boolean(),model:z.string().max(250).nullable().optional()}).parse(req.body);res.json(aiSvc.setProjectPolicy(req.params.id,{enabled:d.enabled,model:d.model||null}))});
 app.post('/api/ai/refine',(req,res,next)=>refine(req,{store,ai:aiSvc},req.body).then(r=>res.json(r)).catch(next));
 app.post('/api/ai/refine/:id/apply',(req,res,next)=>applyProposal(req,{store,ai:aiSvc},req.params.id,req.body).then(r=>res.status(201).json(r)).catch(next));
 app.delete('/api/ai/refine/:id',(req,res)=>res.json(discardProposal(req,req.params.id)));
 app.get('/api/me',(req,res)=>res.json(req.user));
 app.post('/api/projects/mine',(req,res)=>{if(req.user.role!=='manager'&&!allowEmployeeProjects)fail(403,'Employee project creation is disabled');res.status(201).json(store.createOwnProject(req.user,req.body))});
 app.patch('/api/me/preferences',(req,res)=>res.json(store.setMode(req.user,req.body.workspaceMode)));
 app.patch('/api/projects/:id/context',(req,res)=>res.json(store.updateContext(req.user,req.params.id,req.body.context)));
 app.get('/api/artifacts/:id/shares',(req,res)=>res.json(shares.list(store,req.user,req.params.id)));
 app.post('/api/artifacts/:id/shares',(req,res)=>{const {days}=z.object({days:z.number().int().min(1).max(365).nullish()}).parse(req.body||{});res.status(201).json(shares.create(store,req.user,req.params.id,days||null))});
 app.get('/api/artifacts/:id/access',(req,res)=>res.json(grants.list(store,req.user,req.params.id)));
 app.put('/api/artifacts/:id/access',(req,res)=>{if(!accessLimiter.hit(req.user.id))fail(429,'Too many sharing changes. Try again in a minute.');res.json(grants.set(store,req.user,req.params.id,req.body))});
 app.delete('/api/artifacts/:id/access/:user',(req,res)=>res.json(grants.remove(store,req.user,req.params.id,req.params.user)));
 app.delete('/api/artifacts/:id/shares/:share',(req,res)=>res.json(shares.revoke(store,req.user,req.params.id,req.params.share)));
 app.get('/api/projects',(req,res)=>res.json(store.projects(req.user)));
 app.get('/api/projects/:id',(req,res)=>{const p=store.projectRecord(store.access(req.user,req.params.id),req.user);res.json({...p,seenBy:collab.seenBy(store,req.params.id,'')})});
 app.post('/api/projects',manager,(req,res)=>res.status(201).json(store.saveProject(req.user,req.body)));
 app.put('/api/projects/:id',manager,(req,res)=>res.json(store.saveProject(req.user,req.body,req.params.id)));
 app.get('/api/users',manager,(req,res)=>res.json(store.all('SELECT * FROM users ORDER BY name').map(u=>store.publicUser(u))));
 app.delete('/api/users/:id',manager,(req,res)=>{const id=req.params.id;if(id===req.user.id)fail(400,'Cannot delete your own account');const u=store.get('SELECT id,role FROM users WHERE id=?',id);if(!u)fail(404,'User not found');const owned=store.get("SELECT (SELECT count(*) FROM artifacts WHERE created_by=?)+(SELECT count(*) FROM versions WHERE author_id=?)+(SELECT count(*) FROM comments WHERE author_id=?)+(SELECT count(*) FROM attachments WHERE author_id=?)+(SELECT count(*) FROM messages WHERE sender_id=?)+(SELECT count(*) FROM conversations WHERE created_by=?) n",id,id,id,id,id,id).n;if(owned)fail(409,'This account has created documents or messages. Deactivate it instead so its history stays intact.');if(u.role==='manager'&&!store.get("SELECT id FROM users WHERE role='manager' AND active=1 AND id<>? LIMIT 1",id))fail(409,'Cannot delete the last active manager');store.tx(()=>{store.run('UPDATE shares SET created_by=NULL WHERE created_by=?',id);for(const t of ['oauth_access','oauth_refresh'])store.run('DELETE FROM '+t+' WHERE grant_id IN (SELECT id FROM oauth_grants WHERE user_id=?)',id);for(const [t,c] of [['artifact_grants','user_id'],['tokens','user_id'],['sessions','user_id'],['notifications','user_id'],['members','user_id'],['views','user_id'],['message_reads','user_id'],['conversation_members','user_id'],['oauth_grants','user_id'],['activity','actor_id'],['evidence_snapshots','actor_id'],['repo_schedules','owner_id']])store.run('DELETE FROM '+t+' WHERE '+c+'=?',id);store.run('DELETE FROM users WHERE id=?',id)});res.json({ok:true})});
 app.post('/api/users',manager,(req,res)=>{const data=z.object({name:z.string().trim().min(1).max(100),email:z.string().email().max(200),password:z.string().min(12).max(200),role:z.enum(['employee','manager'])}).parse(req.body);if(!demo&&/@fixl\.test$/i.test(data.email))fail(400,'The reserved .test domain is for demo accounts only. Use a real address.');res.status(201).json(store.addUser(data))});
 app.patch('/api/users/:id',manager,(req,res)=>{const {active}=z.object({active:z.boolean()}).parse(req.body);if(req.params.id===req.user.id)fail(400,'Cannot deactivate your own account');if(!store.get('SELECT id FROM users WHERE id=?',req.params.id))fail(404,'User not found');store.tx(()=>{store.run('UPDATE users SET active=? WHERE id=?',active?1:0,req.params.id);if(!active){store.run('DELETE FROM tokens WHERE user_id=?',req.params.id);store.run('DELETE FROM sessions WHERE user_id=?',req.params.id);store.run('UPDATE oauth_grants SET revoked=1 WHERE user_id=?',req.params.id)}});res.json({ok:true})});
 app.get('/api/artifacts',(req,res)=>res.json(store.artifactList(req.user,typeof req.query.projectId==='string'?req.query.projectId:undefined)));
 app.post('/api/artifacts',(req,res)=>{const {projectId,title,content,origin}=req.body;res.status(201).json(store.createArtifact(req.user,projectId,title,content,origin,isTrusted(req)?req.body.ai:undefined))});
 app.get('/api/artifacts/:id',(req,res)=>{const d=store.detail(req.user,req.params.id);res.json({...d,seenBy:d.project.limited?[]:collab.seenBy(store,d.project.id,req.params.id)})});
 app.get('/api/artifacts/:id/versions/:v',(req,res)=>res.json(store.version(req.user,req.params.id,req.params.v)));
 app.post('/api/artifacts/:id/drafts',(req,res)=>res.status(201).json(store.draft(req.user,req.params.id,aiInput(req))));
 app.put('/api/artifacts/:id/versions/:v',(req,res)=>res.json(store.updateDraft(req.user,req.params.id,req.params.v,aiInput(req))));
 app.post('/api/artifacts/:id/versions/:v/submit',(req,res)=>res.json(store.submit(req.user,req.params.id,req.params.v)));
 // Recall a version from review back to an editable draft (author or manager). No manager approval needed; outside the token allowlist.
 app.post('/api/artifacts/:id/versions/:v/recall',(req,res)=>res.json(store.recall(req.user,req.params.id,req.params.v)));
 // Direct self-publish (opt-in via ALLOW_EMPLOYEE_PUBLISH). Managers may always publish their own draft; the author is recorded. Integration tokens cannot reach this route.
 app.post('/api/artifacts/:id/versions/:v/publish',(req,res)=>{if(req.user.role!=='manager'&&!allowEmployeePublish&&store.grantLevel(req.user,req.params.id)<3)fail(403,'Direct publishing is disabled; submit for manager review instead');res.json(store.publishOwn(req.user,req.params.id,req.params.v))});
 app.post('/api/artifacts/:id/versions/:v/review',manager,(req,res)=>{const {action,note}=z.object({action:z.enum(['approve','changes']),note:z.string().max(2000).default('')}).parse(req.body);res.json(store.review(req.user,req.params.id,req.params.v,action,note))});
 app.patch('/api/artifacts/:id/versions/:v',(req,res)=>res.json(store.nameVersion(req.user,req.params.id,req.params.v,req.body?.label)));
 app.post('/api/artifacts/:id/versions/:v/restore',(req,res)=>res.json(store.restore(req.user,req.params.id,req.params.v)));
 app.get('/api/reviews',manager,(req,res)=>res.json(store.queue(req.user)));
 // ----- Seen-by (view receipts): who opened a project / artifact, and when -----
 app.post('/api/projects/:id/seen',(req,res)=>res.json(collab.recordProjectView(store,req.user,req.params.id)));
 app.post('/api/artifacts/:id/seen',(req,res)=>res.json(collab.recordArtifactView(store,req.user,req.params.id)));
 app.post('/api/artifacts/:id/archive',(req,res)=>res.json(store.setArchived(req.user,req.params.id,true)));
 app.post('/api/artifacts/:id/unarchive',(req,res)=>res.json(store.setArchived(req.user,req.params.id,false)));
 app.get('/api/archive',manager,(req,res)=>res.json(store.archive(req.user)));
 // ----- Manager trash: soft delete, restore, and permanent delete. Integration tokens cannot reach these. -----
 app.delete('/api/artifacts/:id',(req,res)=>res.json(store.deleteArtifact(req.user,req.params.id)));
 app.delete('/api/artifacts/:id/versions/:v',manager,(req,res)=>res.json(store.deleteVersion(req.user,req.params.id,req.params.v)));
 app.delete('/api/projects/:id',manager,(req,res)=>res.json(store.deleteProject(req.user,req.params.id)));
 app.get('/api/trash',manager,(req,res)=>res.json(store.trash(req.user)));
 app.post('/api/trash/:kind/:id/restore',manager,(req,res)=>res.json(store.undelete(req.user,req.params.kind,req.params.id)));
 // Permanent and irreversible, and only reachable once an item is already in the trash.
 app.delete('/api/trash/:kind/:id',manager,(req,res)=>res.json(store.purge(req.user,req.params.kind,req.params.id)));
 app.delete('/api/trash',manager,(req,res)=>res.json(store.emptyTrash(req.user)));
 // ----- Member-to-member chat: direct messages + group rooms -----
 app.get('/api/directory',(req,res)=>res.json(collab.directory(store,req.user)));
 app.get('/api/conversations',(req,res)=>res.json(collab.conversations(store,req.user)));
 app.post('/api/conversations',(req,res)=>res.status(201).json(collab.startConversation(store,req.user,req.body)));
 app.get('/api/conversations/:id/messages',(req,res)=>res.json(collab.messages(store,req.user,req.params.id)));
 app.post('/api/conversations/:id/messages',(req,res)=>res.status(201).json(collab.sendMessage(store,req.user,req.params.id,req.body.body)));
 app.post('/api/conversations/:id/read',(req,res)=>{collab.markRead(store,req.user,req.params.id);res.json({ok:true})});
 app.get('/api/activity',(req,res)=>res.json(store.activities(req.user)));
 app.get('/api/tokens',(req,res)=>res.json(store.tokens(req.user)));
 app.post('/api/tokens',(req,res)=>res.status(201).json(store.createToken(req.user,req.body.label)));
 app.delete('/api/tokens/:id',(req,res)=>{store.revokeToken(req.user,req.params.id);res.json({ok:true})});

 app.get('/api/connection',(req,res)=>res.json({oauthEnabled:!!oauth,remoteUrl:oauth?.resource.href||null,githubConfigured:!!github.token,workerEnabled}));
 app.get('/api/oauth/connections',(req,res)=>res.json(oauthConnections(store,req.user)));
 app.delete('/api/oauth/connections/:id',(req,res)=>{revokeConnection(store,req.user,req.params.id);res.json({ok:true})});
 app.post('/api/password',async(req,res)=>{const data=z.object({current:z.string().max(200),next:z.string().min(12).max(200)}).parse(req.body);await features.changePassword(store,req.user,data.current,data.next);web.clear(res);res.json({ok:true})});
 app.get('/api/notifications',(req,res)=>res.json(features.notifications(store,req.user)));
 app.post('/api/notifications/read',(req,res)=>{features.markNotifications(store,req.user,req.body.id);res.json({ok:true})});
 app.get('/api/my-updates',(req,res)=>{const allowed=store.projects(req.user).map(p=>p.id);res.json(store.all('SELECT v.*,a.title artifact_title,a.project_id,p.name project_name,u.name author FROM versions v JOIN artifacts a ON a.id=v.artifact_id JOIN projects p ON p.id=a.project_id JOIN users u ON u.id=v.author_id WHERE v.author_id=? AND v.deleted IS NULL AND a.deleted IS NULL AND p.deleted IS NULL ORDER BY v.updated DESC',req.user.id).filter(v=>allowed.includes(v.project_id)).map(v=>store.versionRecord(v,false)))});
 app.get('/api/artifacts/:id/versions/:v/comments',(req,res)=>res.json(features.comments(store,req.user,req.params.id,req.params.v)));
 app.post('/api/artifacts/:id/versions/:v/comments',(req,res)=>res.status(201).json(features.addComment(store,req.user,req.params.id,req.params.v,req.body.body)));
 app.get('/api/artifacts/:id/versions/:v/attachments',(req,res)=>res.json(features.attachments(store,req.user,req.params.id,req.params.v)));
 app.post('/api/artifacts/:id/versions/:v/attachments',(req,res)=>res.status(201).json(features.addAttachment(store,req.user,req.params.id,req.params.v,req.body.filename,req.body.base64)));
 app.get('/api/artifacts/:id/versions/:v/attachments/:file',(req,res)=>{const f=features.downloadAttachment(store,req.user,req.params.id,req.params.v,req.params.file);res.set({'Content-Type':'application/octet-stream','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(f.filename),'Content-Security-Policy':"default-src 'none'"}).send(Buffer.from(f.bytes))});
 app.delete('/api/artifacts/:id/versions/:v/attachments/:file',(req,res)=>{features.removeAttachment(store,req.user,req.params.id,req.params.v,req.params.file);res.json({ok:true})});
 app.get('/api/projects/:id/repositories',(req,res)=>res.json(features.listRepositories(store,req.user,req.params.id)));
 app.post('/api/projects/:id/repositories',manager,(req,res)=>res.status(201).json(features.addRepository(store,req.user,req.params.id,req.body)));
 app.delete('/api/projects/:id/repositories/:repo',manager,(req,res)=>{features.removeRepository(store,req.user,req.params.id,req.params.repo);res.json({ok:true})});
 app.get('/api/projects/:id/repositories/:repo/snapshots',(req,res)=>res.json(features.snapshots(store,req.user,req.params.id,req.params.repo)));
 app.post('/api/projects/:id/repositories/:repo/refresh',async(req,res)=>res.json(await features.syncRepository(store,req.user,req.params.id,req.params.repo,github)));
 app.get('/api/projects/:id/schedules',(req,res)=>res.json(features.schedules(store,req.user,req.params.id)));
 app.put('/api/projects/:id/repositories/:repo/schedule',manager,(req,res)=>res.json(features.saveSchedule(store,req.user,req.params.id,req.params.repo,req.body)));
 app.get('/api/projects/:id/webhooks',(req,res)=>res.json(features.listWebhooks(store,req.user,req.params.id)));
 // ----- Read-only GitHub browsing (chat "+" picker and Claude's tools). Allowlisted repos only. -----
 const q=(req,k,d='')=>typeof req.query[k]==='string'?req.query[k]:d;
 app.get('/api/projects/:id/github/tree',async(req,res)=>res.json(await gh.tree(store,req.user,req.params.id,q(req,'repo'),q(req,'path'),github)));
 app.get('/api/projects/:id/github/file',async(req,res)=>res.json(await gh.file(store,req.user,req.params.id,q(req,'repo'),q(req,'path'),github)));
 app.get('/api/projects/:id/github/commits',async(req,res)=>res.json(await gh.commits(store,req.user,req.params.id,q(req,'repo'),github)));
 app.get('/api/projects/:id/github/pulls',async(req,res)=>res.json(await gh.pulls(store,req.user,req.params.id,q(req,'repo'),q(req,'state','open'),github)));
 app.get('/api/projects/:id/github/issues',async(req,res)=>res.json(await gh.issues(store,req.user,req.params.id,q(req,'repo'),q(req,'state','open'),github)));
 // Remote MCP is stateless and authenticates every request. Publishing tools are intentionally absent.
 const mcpGate=(req,res,next)=>{if(store.authToken(bearer(req)))return next();if(oauth)res.set('WWW-Authenticate','Bearer resource_metadata="'+oauth.metadata+'", scope="artifacts"');res.status(401).json({error:'Personal integration token or authorized OAuth connection required'})};
 app.post('/mcp',mcpGate,express.json({limit:'6mb'}),async(req,res)=>{const token=bearer(req);const server=createMcp(async(method,path,body)=>{const r=await fetch('http://127.0.0.1:'+req.socket.localPort+path,{method,headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const result=await r.json();if(!r.ok)throw Error(result.error);return result});const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});res.on('close',()=>{transport.close().catch(()=>{});server.close().catch(()=>{})});await server.connect(transport);await transport.handleRequest(req,res,req.body)});
 app.get('/mcp',(_,res)=>res.status(405).end());app.delete('/mcp',(_,res)=>res.status(405).end());
 app.use('/api',(_,res)=>res.status(404).json({error:'API route not found'}));
 const dist=resolve(ROOT,'dist');if(existsSync(dist)){app.use((req,res,next)=>{res.set('Content-Security-Policy',APP_CSP);next()});app.use(express.static(dist));app.get(/.*/,(_,res)=>res.sendFile(resolve(dist,'index.html')))}
 app.use((err,req,res,next)=>{if(res.headersSent)return next(err);const validation=err instanceof ZodError;const status=validation?400:(err.status||500);if(status>=500)console.error(err);// Messages we raise deliberately (HttpError) are written for the user and stay visible even at
// 5xx — e.g. "Configure a server-side read-only GITHUB_TOKEN". Unexpected failures stay masked.
res.status(status).json({error:validation?err.issues.map(i=>i.path.join('.')+': '+i.message).join('; '):(status<500||err instanceof HttpError)?err.message:'Internal server error'})});return app
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const demo=process.env.DEMO_MODE!=='false',host=process.env.HOST||'127.0.0.1',port=Number(process.env.PORT||5050);if(demo&&!['127.0.0.1','localhost','::1'].includes(host))throw Error('Demo mode must only bind to loopback. Disable DEMO_MODE before remote deployment.');
 const store=new Store(process.env.DB_PATH||resolve(ROOT,'data',demo?'demo.sqlite':'production.sqlite'),{demo,adminEmail:process.env.ADMIN_EMAIL,adminPassword:process.env.ADMIN_PASSWORD});
 if(!demo&&store.get("SELECT id FROM users WHERE email LIKE '%@fixl.test' AND length(id)<>36 LIMIT 1"))throw Error('Demo-seeded database detected. Use a fresh non-demo DB and a real ADMIN_EMAIL.');const publicUrl=process.env.PUBLIC_URL||null;if(publicUrl&&demo)throw Error('PUBLIC_URL requires DEMO_MODE=false and a fresh private database');if(publicUrl&&process.env.SECURE_COOKIE!=='true')throw Error('Hosted OAuth requires SECURE_COOKIE=true');
 // Signing in from Claude needs no setup on a local server: OAuth is switched on for the loopback address, with a signing key
 // generated once and kept next to the database. A hosted deployment keeps using PUBLIC_URL and OAUTH_ENCRYPTION_KEY.
 const loopback=['127.0.0.1','localhost'].includes(host);let localOAuth=null;
 if(!publicUrl&&loopback&&process.env.OAUTH_LOCAL!=='false'){const dbFile=process.env.DB_PATH||resolve(ROOT,'data',demo?'demo.sqlite':'production.sqlite'),keyFile=resolve(dirname(dbFile),'oauth.key');mkdirSync(dirname(keyFile),{recursive:true});if(!existsSync(keyFile))writeFileSync(keyFile,randomBytes(32).toString('hex'),{mode:0o600});localOAuth={publicUrl:'http://127.0.0.1:'+port,allowLocalTest:true,encryptionKey:readFileSync(keyFile,'utf8').trim(),redirectUris:[]}}
 // The key that encrypts the AI provider keys saved in Settings. Set AI_SETTINGS_KEY, or one is generated once and kept next to the database.
 const aiSecret=(()=>{if(process.env.AI_SETTINGS_KEY)return process.env.AI_SETTINGS_KEY;const dbFile=process.env.DB_PATH||resolve(ROOT,'data',demo?'demo.sqlite':'production.sqlite'),f=resolve(dirname(dbFile),'ai.key');mkdirSync(dirname(f),{recursive:true});if(!existsSync(f))writeFileSync(f,randomBytes(32).toString('hex'),{mode:0o600});return readFileSync(f,'utf8').trim()})();
 const githubConfig={token:process.env.GITHUB_TOKEN,allowlist:(process.env.GITHUB_ALLOWED_REPOS||'').split(',').map(x=>x.trim()).filter(Boolean)};
 const app=createApp(store,{demo,secureCookie:process.env.SECURE_COOKIE==='true',allowedOrigins:[...(process.env.ALLOWED_ORIGINS||'http://localhost:5173,http://127.0.0.1:5173,http://localhost:5050,http://127.0.0.1:5050').split(','),...(publicUrl?[new URL(publicUrl).origin]:[])],jwtSecret:process.env.JWT_SECRET,google:{clientId:process.env.GOOGLE_CLIENT_ID,clientSecret:process.env.GOOGLE_CLIENT_SECRET,redirectUri:process.env.GOOGLE_REDIRECT_URI,allowedDomain:process.env.GOOGLE_ALLOWED_DOMAIN},github:githubConfig,trustProxy:/^\d+$/.test(process.env.TRUST_PROXY||'')?Number(process.env.TRUST_PROXY):(process.env.TRUST_PROXY||null),workerEnabled:process.env.EVIDENCE_WORKER==='true',webhookSecret:process.env.GITHUB_WEBHOOK_SECRET,allowSelfRegistration:process.env.ALLOW_SELF_REGISTRATION==='true',allowEmployeeProjects:process.env.ALLOW_EMPLOYEE_PROJECTS==='true',allowEmployeePublish:process.env.ALLOW_EMPLOYEE_PUBLISH==='true',ai:{secret:aiSecret,apiKey:process.env.ANTHROPIC_API_KEY,anthropicBaseUrl:process.env.ANTHROPIC_BASE_URL||undefined,openaiKey:process.env.AI_OPENAI_API_KEY,openaiBaseUrl:process.env.AI_OPENAI_BASE_URL,openaiModels:(process.env.AI_OPENAI_MODELS||'').split(',').map(x=>x.trim()).filter(Boolean),perHour:Number(process.env.CHAT_MESSAGES_PER_HOUR)||undefined},oauthOptions:publicUrl?{publicUrl,encryptionKey:process.env.OAUTH_ENCRYPTION_KEY,redirectUris:(process.env.OAUTH_REDIRECT_URIS||'https://claude.ai/api/mcp/auth_callback').split(','),allowLoopback:process.env.OAUTH_ALLOW_LOOPBACK!=='false'}:localOAuth});
 const server=app.listen(port,host,()=>console.log('Fixl Artifact Hub listening on http://'+host+':'+port));const maintain=()=>{try{store.maintain()}catch(e){console.error('Maintenance:',e.message)}};maintain();setInterval(maintain,6*3600000).unref();let workerTimer=null,working=false;if(process.env.EVIDENCE_WORKER==='true'){if(!githubConfig.token||!githubConfig.allowlist.length)throw Error('EVIDENCE_WORKER requires configured GitHub token and allowlist');workerTimer=setInterval(async()=>{if(working)return;working=true;try{await features.runEvidenceJobs(store,githubConfig)}catch(e){console.error('Evidence worker:',e.message)}finally{working=false}},60000)}
 const shutdown=()=>{if(workerTimer)clearInterval(workerTimer);server.close(()=>{store.close();process.exit(0)});setTimeout(()=>process.exit(1),10000).unref()};process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown);
}
