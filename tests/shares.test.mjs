// Public share links: a revocable, read-only view of the PUBLISHED version only.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../server/store.mjs';
import {createApp} from '../server/index.mjs';
let store,server,base,mgr,harish;
before(async()=>{store=new Store(':memory:');server=createApp(store).listen(0,'127.0.0.1');
 await new Promise(r=>server.on('listening',r));base='http://127.0.0.1:'+server.address().port;
 mgr=await login('arjun');harish=await login('harish')});
after(async()=>{await new Promise(r=>server.close(r));store.close()});
async function login(name){const r=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:name+'@fixl.test',password:'FixlDemo!2026'})});assert.equal(r.status,200);return {cookie:r.headers.get('set-cookie').split(';')[0],user:await r.json()}}
async function req(path,who,method='GET',body){const r=await fetch(base+'/api'+path,{method,headers:{...(who?{Cookie:who.cookie}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,data:await r.json(),headers:r.headers}}
// A reader with no session at all - this is what someone following the link is.
const open=t=>fetch(base+'/api/shared/'+encodeURIComponent(t));

test('only a manager or the creator may share, and only once something is published',async()=>{
 // Manager creates a document; harish can read it but did not create it.
 const made=(await req('/artifacts',mgr,'POST',{projectId:'hephestia',title:'Shareable note',content:{type:'text',source:'draft only'}})).data.artifact;
 assert.equal((await req('/artifacts/'+made.id+'/shares',harish,'POST',{})).status,403);
 // Nothing is published yet, so there is nothing a public reader could be shown.
 const early=await req('/artifacts/'+made.id+'/shares',mgr,'POST',{});
 assert.equal(early.status,409);
 assert.match(early.data.error,/Publish a version/);
});

test('a share link serves the published version to a reader with no session, and hides drafts',async()=>{
 const made=await req('/artifacts/hephestia-tracker/shares',mgr,'POST',{});
 assert.equal(made.status,201);
 const token=made.data.token;
 assert.match(token,/^[a-f0-9]{64}$/,'the token must be long and random');

 const r=await open(token);
 assert.equal(r.status,200);
 const doc=await r.json();
 assert.equal(doc.title,'Development tracker');
 assert.equal(doc.project,'HEPHESTIA');
 assert.ok(doc.content,'the published content is served');
 assert.equal(r.headers.get('x-robots-tag'),'noindex, nofollow');
 // Nothing about who wrote it, and no internal identifiers, leak to the public.
 const keys=Object.keys(doc).join(',');
 assert.ok(!/author|email|created_by|project_id|id$/.test(keys),'unexpected field exposed: '+keys);

 // A later draft must not change what the public link shows.
 const before=(await req('/artifacts/hephestia-tracker',mgr)).data.published;
 const draft=(await req('/artifacts/hephestia-tracker/drafts',mgr,'POST',{content:{...structuredClone(before.content),rows:before.content.rows},baseVersionId:before.id,summary:'Unpublished edit',evidence:['x'],origin:'manual'})).data;
 assert.ok(draft.id);
 assert.equal((await (await open(token)).json()).number,before.number,'the public link still shows the published version');
});

test('a share link stops working once revoked, and a made-up token is never accepted',async()=>{
 const {data}=await req('/artifacts/hephestia-tracker/shares',mgr,'POST',{});
 assert.equal((await open(data.token)).status,200);
 const listed=(await req('/artifacts/hephestia-tracker/shares',mgr)).data;
 assert.ok(listed.some(s=>s.id===data.id));
 assert.ok(!JSON.stringify(listed).includes(data.token),'listing a link must never return the token again');

 assert.equal((await req('/artifacts/hephestia-tracker/shares/'+data.id,mgr,'DELETE')).status,200);
 assert.equal((await open(data.token)).status,404);

 // A made-up token must never return a document, whatever shape it takes.
 for(const bad of ['nope','../../etc/passwd','a'.repeat(64),'A'.repeat(64),'']){
  const st=(await open(bad)).status;
  assert.notEqual(st,200,'this token should not open a document: '+JSON.stringify(bad));
 }
});
