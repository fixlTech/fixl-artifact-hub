import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../server/store.mjs';
import {createApp} from '../server/index.mjs';
import {allPermissions,contributor,permissionKeys} from '../server/permissions.mjs';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
let store,server,base,emp,mgr;
const viewer=Object.fromEntries(permissionKeys.map(k=>[k,false]));
const content={type:'text',source:'Daily work report\nFinished feature testing'};
before(async()=>{store=new Store(':memory:');server=createApp(store).listen(0,'127.0.0.1');await new Promise(r=>server.on('listening',r));base='http://127.0.0.1:'+server.address().port;emp=await login('harish');mgr=await login('arjun')});
after(async()=>{await new Promise(r=>server.close(r));store.close()});
async function login(name){const r=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:name+'@fixl.test',password:'FixlDemo!2026'})});assert.equal(r.status,200);return {cookie:r.headers.get('set-cookie').split(';')[0],user:await r.json()}}
async function req(path,user,method='GET',body,bearer){const r=await fetch(base+'/api'+path,{method,headers:{...(user?{Cookie:user.cookie}:{}),...(bearer?{Authorization:'Bearer '+bearer}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,data:await r.json()}}
async function assign(project,permissions){const {data:p}=await req('/projects/'+project,mgr);const members=p.members.filter(x=>x!=='harish');if(permissions)members.push('harish');const mp={...p.memberPermissions};if(permissions)mp.harish=permissions;else delete mp.harish;const r=await req('/projects/'+project,mgr,'PUT',{...p,members,memberPermissions:mp});assert.equal(r.status,200,JSON.stringify(r.data));return r.data}
test('workspace preference defaults by role and persists across logins; not a privilege change',async()=>{assert.equal(emp.user.workspaceMode,'simple');assert.equal(mgr.user.workspaceMode,'advanced');assert.equal((await req('/me/preferences',emp,'PATCH',{workspaceMode:'advanced'})).data.workspaceMode,'advanced');assert.equal((await login('harish')).user.workspaceMode,'advanced');assert.equal((await req('/users',emp)).status,403);assert.equal((await req('/me/preferences',emp,'PATCH',{workspaceMode:'admin'})).status,400);assert.equal((await req('/me/preferences',mgr,'PATCH',{workspaceMode:'simple'})).data.workspaceMode,'simple');assert.equal((await req('/users',mgr)).status,200)});
test('independent permissions across multiple projects; no metadata for unassigned work',async()=>{await assign('neith',viewer);await assign('tma',{...contributor,manageContext:true,refreshEvidence:false});const {data:ps}=await req('/projects',emp);assert.deepEqual(ps.map(p=>p.id).sort(),['hephestia','neith','tma']);assert.deepEqual(ps.find(p=>p.id==='neith').permissions,viewer);assert(!ps.find(p=>p.id==='neith').memberPermissions);assert(!ps.find(p=>p.id==='neith').context.some(c=>c.kind==='repository'));assert.equal((await req('/projects/dsr',emp)).status,403);assert.equal((await req('/artifacts/neith-tracker',emp)).status,200);assert.equal((await req('/projects/neith',emp,'PUT',{name:'Attack'})).status,403);const d=(await req('/artifacts/neith-tracker',emp)).data;assert.equal((await req('/artifacts',emp,'POST',{projectId:'neith',title:'Forbidden',content})).status,403);assert.equal((await req('/artifacts/neith-tracker/drafts',emp,'POST',{content:d.published.content,baseVersionId:d.published.id})).status,403);assert.equal((await req('/artifacts/neith-tracker/versions/'+d.published.id+'/comments',emp,'POST',{body:'Forbidden'})).status,403);assert.equal((await req('/projects/neith/repositories',emp)).status,403);const created=await req('/artifacts',emp,'POST',{projectId:'hephestia',title:'Daily report from template',content});assert.equal(created.status,201);assert.equal((await req('/artifacts/'+created.data.artifact.id+'/versions/'+created.data.version.id+'/submit',emp,'POST',{})).status,200)});
test('delegated references and evidence access do not grant manager actions',async()=>{const context=[{kind:'document',label:'QA notes',value:'Shared QA docs'}];assert.equal((await req('/projects/tma/context',emp,'PATCH',{context})).status,200);assert.deepEqual((await req('/projects/tma',mgr)).data.context,context);assert.equal((await req('/projects/hephestia/context',emp,'PATCH',{context})).status,403);assert.equal((await req('/projects/tma/repositories',emp)).status,200);const repo=(await req('/projects/tma/repositories',mgr,'POST',{owner:'demo',repository:'private',branch:'main'})).data;assert.equal((await req('/projects/tma/repositories/'+repo.id+'/refresh',emp,'POST',{})).status,403);assert.equal((await req('/projects/tma/repositories',emp,'POST',{owner:'demo',repository:'bad',branch:'main'})).status,403);const p=(await req('/projects/tma',mgr)).data;assert.equal((await req('/projects/tma',mgr,'PUT',{...p,memberPermissions:{...p.memberPermissions,harish:{...viewer,refreshEvidence:true}}})).status,400)});
test('existing sessions and MCP connections obey permission changes immediately',async()=>{const created=(await req('/artifacts',emp,'POST',{projectId:'hephestia',title:'Permission regression',content})).data;const path='/artifacts/'+created.artifact.id+'/versions/'+created.version.id;const token=(await req('/tokens',emp,'POST',{label:'Permission test'})).data.token;const client=new Client({name:'permission-test',version:'1'});await client.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+token}}}));await assign('hephestia',viewer);assert.equal((await req(path,emp,'PUT',{content,baseVersionId:null})).status,403);assert.equal((await req(path+'/submit',emp,'POST',{})).status,403);assert.equal((await req(path+'/attachments',emp,'POST',{filename:'a.txt',base64:'YQ=='})).status,403);const rejected=await client.callTool({name:'create_artifact',arguments:{projectId:'hephestia',title:'Forbidden',content}});assert.equal(rejected.isError,true);assert.match(rejected.content[0].text,/permission denied/i);await assign('hephestia',null);assert.equal((await req('/artifacts/'+created.artifact.id,emp)).status,403);assert.equal((await req('/projects/hephestia',null,'GET',null,token)).status,403);const denied=await client.callTool({name:'get_artifact',arguments:{artifactId:created.artifact.id}});assert.equal(denied.isError,true);await client.close();assert.equal((await req('/artifacts/'+created.artifact.id,mgr)).status,200);await assign('hephestia',contributor);assert.equal((await req(path+'/submit',emp,'POST',{})).status,200)});
test('V0.2 database migration retains old memberships, artifacts and safe defaults',()=>{const path=mkdtempSync(join(tmpdir(),'fixl-v03-'));const file=join(path,'legacy.sqlite');let s=new Store(file);s.close();const old=new DatabaseSync(file);old.exec('ALTER TABLE users DROP COLUMN workspace_mode; ALTER TABLE members DROP COLUMN permissions;');old.close();s=new Store(file);const u=s.publicUser(s.get("SELECT * FROM users WHERE id='harish'"));assert.equal(u.workspaceMode,'simple');assert.deepEqual(s.permissions(u,'hephestia'),contributor);assert.equal(s.detail(u,'hephestia-tracker').published.content.rows[0].feature,'Cinema Studio');s.close();rmSync(path,{recursive:true,force:true})});
test('employee self-service projects are opt-in; creator owns it, manager sees it, cannot publish',async()=>{
 assert.equal((await req('/projects/mine',emp,'POST',{name:'Blocked'})).status,403); // disabled on the shared server
 const s2=new Store(':memory:');const app=createApp(s2,{allowEmployeeProjects:true}).listen(0,'127.0.0.1');
 await new Promise(r=>app.on('listening',r));const b2='http://127.0.0.1:'+app.address().port;
 const lg=async n=>(await fetch(b2+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:n+'@fixl.test',password:'FixlDemo!2026'})})).headers.get('set-cookie').split(';')[0];
 const rq=async(path,cookie,method='GET',body)=>{const r=await fetch(b2+'/api'+path,{method,headers:{Cookie:cookie,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,data:await r.json()}};
 const e2=await lg('harish'),m2=await lg('arjun');
 assert.equal((await (await fetch(b2+'/api/health')).json()).employeeProjects,true);
 const created=await rq('/projects/mine',e2,'POST',{name:'Harish personal project',description:'mine'});
 assert.equal(created.status,201);const pid=created.data.id;assert.equal(created.data.permissions.createArtifact,true);
 const art=await rq('/artifacts',e2,'POST',{projectId:pid,title:'My doc',content});assert.equal(art.status,201);
 assert((await rq('/projects',m2)).data.some(p=>p.id===pid)); // manager sees the employee-created project
 assert((await rq('/artifacts',m2)).data.some(a=>a.id===art.data.artifact.id));
 assert.equal((await rq('/artifacts/'+art.data.artifact.id+'/versions/'+art.data.version.id+'/review',e2,'POST',{action:'approve'})).status,403); // employee cannot publish
 await new Promise(r=>app.close(r));s2.close();
});

test('direct employee publish is opt-in; author is recorded, publishes without manager, blocks others',async()=>{
 assert.equal((await req('/artifacts/x/versions/y/publish',emp,'POST',{})).status,403); // disabled on the shared server
 const s3=new Store(':memory:');const app=createApp(s3,{allowEmployeeProjects:true,allowEmployeePublish:true}).listen(0,'127.0.0.1');
 await new Promise(r=>app.on('listening',r));const b3='http://127.0.0.1:'+app.address().port;
 const lg=async n=>(await fetch(b3+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:n+'@fixl.test',password:'FixlDemo!2026'})})).headers.get('set-cookie').split(';')[0];
 const rq=async(path,cookie,method='GET',body)=>{const r=await fetch(b3+'/api'+path,{method,headers:{Cookie:cookie,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,data:await r.json()}};
 const e3=await lg('harish'),n3=await lg('narendra');
 assert.equal((await (await fetch(b3+'/api/health')).json()).employeePublish,true);
 const pid=(await rq('/projects/mine',e3,'POST',{name:'Harish direct'})).data.id;
 const art=(await rq('/artifacts',e3,'POST',{projectId:pid,title:'Status',content})).data;
 const aid=art.artifact.id,v1=art.version.id;
 const pub=await rq('/artifacts/'+aid+'/versions/'+v1+'/publish',e3,'POST',{}); // employee publishes with no manager
 assert.equal(pub.status,200);assert.equal(pub.data.state,'published');
 const det=(await rq('/artifacts/'+aid,e3)).data;
 assert.equal(det.artifact.published_id,v1); // it is now the current published version
 assert.equal(det.versions.find(v=>v.id===v1).author,'Harish'); // attribution: who did it
 assert((await rq('/activity',e3)).data.some(l=>l.action==='published'&&l.actor==='Harish')); // activity shows the employee published
 // A non-member cannot publish in this project, and no one can publish someone else's draft.
 assert.equal((await rq('/artifacts/'+aid+'/versions/'+v1+'/publish',n3,'POST',{})).status,403); // narendra has no access
 // Second version: draft on top of published, then self-publish supersedes v1.
 const d2=(await rq('/artifacts/'+aid+'/drafts',e3,'POST',{content:{type:'text',source:'updated'},baseVersionId:v1})).data;
 const pub2=await rq('/artifacts/'+aid+'/versions/'+d2.id+'/publish',e3,'POST',{});assert.equal(pub2.status,200);
 const det2=(await rq('/artifacts/'+aid,e3)).data;assert.equal(det2.artifact.published_id,d2.id);
 assert.equal(det2.versions.find(v=>v.id===v1).state,'superseded');
 // Integration tokens still cannot publish (publishing is a human session action).
 const tok=(await rq('/tokens',e3,'POST',{label:'t'})).data.token;
 const tokPub=await fetch(b3+'/api/artifacts/'+aid+'/versions/'+d2.id+'/publish',{method:'POST',headers:{Authorization:'Bearer '+tok,'Content-Type':'application/json'},body:'{}'});
 assert.equal(tokPub.status,403); // valid token, but the publish route is outside the token allowlist
 await new Promise(r=>app.close(r));s3.close();
});

test('author recalls an in-review version without a manager, then edits and publishes; review can also be published directly',async()=>{
 const s4=new Store(':memory:');const app=createApp(s4,{allowEmployeeProjects:true,allowEmployeePublish:true}).listen(0,'127.0.0.1');
 await new Promise(r=>app.on('listening',r));const b4='http://127.0.0.1:'+app.address().port;
 const lg=async n=>(await fetch(b4+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:n+'@fixl.test',password:'FixlDemo!2026'})})).headers.get('set-cookie').split(';')[0];
 const rq=async(path,cookie,method='GET',body)=>{const r=await fetch(b4+'/api'+path,{method,headers:{Cookie:cookie,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,data:await r.json()}};
 const e4=await lg('harish'),n4=await lg('narendra');
 const pid=(await rq('/projects/mine',e4,'POST',{name:'Recall test'})).data.id;
 const art=(await rq('/artifacts',e4,'POST',{projectId:pid,title:'DSR',content:{type:'html',source:'<h1>Year 2026</h1>'}})).data;
 const aid=art.artifact.id,v1=art.version.id;
 assert.equal((await rq('/artifacts/'+aid+'/versions/'+v1+'/submit',e4,'POST',{})).status,200); // v1 → review
 assert.equal((await rq('/artifacts/'+aid+'/versions/'+v1,e4,'PUT',{content:{type:'html',source:'x'},baseVersionId:null})).status,409); // locked while in review
 assert.equal((await rq('/artifacts/'+aid+'/versions/'+v1+'/recall',n4,'POST',{})).status,403); // non-member cannot recall
 const rc=await rq('/artifacts/'+aid+'/versions/'+v1+'/recall',e4,'POST',{});assert.equal(rc.status,200);assert.equal(rc.data.state,'draft'); // author recalls, no manager
 assert.equal((await rq('/artifacts/'+aid+'/versions/'+v1,e4,'PUT',{content:{type:'html',source:'<h1>Year 2027</h1>'},baseVersionId:null})).status,200); // now editable
 const pub=await rq('/artifacts/'+aid+'/versions/'+v1+'/publish',e4,'POST',{});assert.equal(pub.status,200);assert.equal(pub.data.state,'published');
 assert.equal((await rq('/artifacts/'+aid+'/versions/'+v1+'/recall',e4,'POST',{})).status,409); // cannot recall a non-review version
 // A second artifact: submit then publish DIRECTLY from review (self-approve) without recalling.
 const art2=(await rq('/artifacts',e4,'POST',{projectId:pid,title:'DSR2',content:{type:'text',source:'draft'}})).data;
 const a2=art2.artifact.id,w1=art2.version.id;
 assert.equal((await rq('/artifacts/'+a2+'/versions/'+w1+'/submit',e4,'POST',{})).status,200);
 assert.equal((await rq('/artifacts/'+a2+'/versions/'+w1+'/publish',e4,'POST',{})).status,200); // review → published directly
 await new Promise(r=>app.close(r));s4.close();
});
