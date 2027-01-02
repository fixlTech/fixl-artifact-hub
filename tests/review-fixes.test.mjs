// Regressions for the issues found in the code review (share-link FK failures, patch_artifact, chat limits, rate limits, headers, pruning).
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {Store,hashToken} from '../server/store.mjs';
import {createApp} from '../server/index.mjs';
import {createLimiter} from '../server/ratelimit.mjs';
import {createAi} from '../server/ai.mjs';
import {TOOLS} from '../server/chat.mjs';

let store,server,base,mgr,harish;
before(async()=>{store=new Store(':memory:');server=createApp(store,{ai:{apiKey:'test-key-never-used',perHour:0}}).listen(0,'127.0.0.1');
 await new Promise(r=>server.on('listening',r));base='http://127.0.0.1:'+server.address().port;
 mgr=await login('arjun');harish=await login('harish')});
after(async()=>{await new Promise(r=>server.close(r));store.close()});
async function login(name){const r=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:name+'@fixl.test',password:'FixlDemo!2026'})});assert.equal(r.status,200);return {cookie:r.headers.get('set-cookie').split(';')[0],user:await r.json()}}
async function req(path,who,method='GET',body){const r=await fetch(base+'/api'+path,{method,headers:{...(who?{Cookie:who.cookie}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,data:await r.json().catch(()=>null),headers:r.headers}}
// A published HTML document owned by the manager.
async function publishedHtml(title,source){
 const made=(await req('/artifacts',mgr,'POST',{projectId:'hephestia',title,content:{type:'html',source}})).data;
 assert.equal((await req(`/artifacts/${made.artifact.id}/versions/${made.version.id}/publish`,mgr,'POST')).status,200);
 return made.artifact.id;
}

test('permanent delete works for an artifact that has public share links, and kills the links',async()=>{
 const id=await publishedHtml('Shared then purged','<p>x</p>');
 const link=(await req(`/artifacts/${id}/shares`,mgr,'POST',{})).data;
 assert.equal((await fetch(base+'/api/shared/'+link.token)).status,200);
 assert.equal((await req('/artifacts/'+id,mgr,'DELETE')).status,200);
 assert.equal((await fetch(base+'/api/shared/'+link.token)).status,404,'trashed document is no longer served');
 assert.equal((await req('/trash/artifact/'+id,mgr,'DELETE')).status,200,'purge must not trip over the share row');
 assert.equal(store.get('SELECT count(*) n FROM shares WHERE artifact_id=?',id).n,0);
 // ... and the same through "empty trash".
 const id2=await publishedHtml('Shared then trash-emptied','<p>y</p>');
 await req(`/artifacts/${id2}/shares`,mgr,'POST',{});
 await req('/artifacts/'+id2,mgr,'DELETE');
 assert.equal((await req('/trash',mgr,'DELETE')).status,200);
});

test('deleting a manager who created a share link succeeds and the link keeps working',async()=>{
 const m2=(await req('/users',mgr,'POST',{name:'Second',email:'second@example.com',password:'a-long-password-1',role:'manager'})).data;
 store.run("UPDATE users SET password=(SELECT password FROM users WHERE id='manager') WHERE id=?",m2.id);
 const r=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'second@example.com',password:'FixlDemo!2026'})});
 const second={cookie:r.headers.get('set-cookie').split(';')[0]};
 const id=await publishedHtml('Link made by someone else','<p>z</p>');
 const link=(await req(`/artifacts/${id}/shares`,second,'POST',{})).data;
 const del=await req('/users/'+m2.id,mgr,'DELETE');
 assert.equal(del.status,200,JSON.stringify(del.data));
 assert.equal((await fetch(base+'/api/shared/'+link.token)).status,200,'the link belongs to the document, not its creator');
});

test('patch_artifact accumulates edits in the same draft instead of restarting from the published text',async()=>{
 const id=await publishedHtml('Patch me','<p>AAA</p><p>CCC</p>');
 const call=async(method,path,body)=>{const r=await fetch(base+path,{method,headers:{Cookie:mgr.cookie,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const j=await r.json();if(!r.ok)throw new Error(j.error);return j};
 const patch=TOOLS.find(t=>t.name==='patch_artifact');
 const one=await patch.exec(call,{artifactId:id,replacements:[{find:'AAA',replace:'BBB'}],summary:'first'});
 assert.equal(one.mode,'create');
 const two=await patch.exec(call,{artifactId:id,replacements:[{find:'CCC',replace:'DDD'}],summary:'second'});
 assert.equal(two.mode,'update','the second patch must build on the first draft');
 const d=(await req('/artifacts/'+id,mgr)).data;
 const drafts=d.versions.filter(v=>v.state==='draft');
 assert.equal(drafts.length,1,'one draft, not one per patch');
 const full=(await req(`/artifacts/${id}/versions/${drafts[0].id}`,mgr)).data;
 assert.equal(full.content.source,'<p>BBB</p><p>DDD</p>');
 // A draft that is awaiting review is locked: patching must not fork a second draft from published.
 assert.equal((await req(`/artifacts/${id}/versions/${drafts[0].id}/submit`,mgr,'POST')).status,200);
 await assert.rejects(patch.exec(call,{artifactId:id,replacements:[{find:'BBB',replace:'EEE'}]}),/awaiting manager review/);
});

test('chat is limited per user and refuses oversized conversations before any model call',async()=>{
 const tooBig=await req('/chat',harish,'POST',{messages:[{role:'user',content:'x'.repeat(450000)}]});
 assert.equal(tooBig.status,413);
 const limited=await req('/chat',harish,'POST',{messages:[{role:'user',content:'hello'}]});
 assert.equal(limited.status,429);
 assert.match(limited.data.error,/Chat limit reached/);
});

test("an employee's activity feed is not crowded out by other projects' activity",async()=>{
 const own=await req('/artifacts',harish,'POST',{projectId:'hephestia',title:'My note',content:{type:'text',source:'hi'}});
 assert.equal(own.status,201);
 for(let i=0;i<400;i++)store.log({id:'manager'},'neith',null,'project_updated','noise '+i);
 const feed=(await req('/activity',harish)).data;
 assert.ok(feed.some(a=>a.action==='draft_created'&&a.actor_id===harish.user.id),'own activity must still be listed');
 assert.ok(feed.every(a=>a.project_id!=='neith'),'no activity from projects the employee is not in');
 assert.equal((await req('/activity',mgr)).data.length,80);
});

test('artifact list keeps its visibility rules and derived fields',async()=>{
 const m=(await req('/artifacts',mgr)).data,h=(await req('/artifacts',harish)).data;
 assert.ok(m.length>=h.length);
 assert.ok(h.every(a=>a.project_id==='hephestia'));
 const t=m.find(a=>a.id==='hephestia-tracker');
 assert.equal(t.published_number,1);assert.equal(typeof t.updated,'string');assert.ok('pending_count' in t);
 const only=(await req('/artifacts?projectId=hephestia',mgr)).data;
 assert.ok(only.every(a=>a.project_id==='hephestia'));
 assert.equal((await req('/artifacts?projectId=neith',harish)).status,403);
});

test('rate limiter forgets expired windows so its map cannot grow without bound',async()=>{
 const l=createLimiter({limit:2,windowMs:5,max:10});
 assert.ok(l.hit('a'));assert.ok(l.hit('a'));assert.ok(!l.hit('a'),'third hit in the window is refused');
 for(let i=0;i<50;i++)l.hit('k'+i);
 await new Promise(r=>setTimeout(r,20));
 l.hit('fresh');
 assert.ok(l.size<=2,'expired windows are dropped, size='+l.size);
 l.reset('fresh');assert.ok(l.hit('fresh'));
});

// Pruning only EXPIRED windows left the map unbounded whenever every window was still open.
// /api/shared/:token is public and keyed on the caller's address, so that is reachable.
test('rate limiter stays bounded even when every window is still open',async()=>{
 const max=200,l=createLimiter({limit:5,windowMs:600000,max});
 for(let i=0;i<max*5;i++)l.hit('addr-'+i);
 assert.ok(l.size<=max,'size must stay within max, got '+l.size);
 // It still counts: a key it is currently holding keeps its own window.
 const k='addr-'+(max*5-1);
 assert.ok(l.hit(k));assert.ok(l.hit(k));assert.ok(l.hit(k));assert.ok(l.hit(k));
 assert.ok(!l.hit(k),'the sixth hit in the window is refused');
});

// unseal() returns '' for every failure, so a key that will not decrypt looked exactly like no
// key at all and the manager was told "the AI is not set up yet" with the key sitting right there.
test('a saved provider key that will not decrypt is reported as unreadable, not as missing',()=>{
 const s=new Store(':memory:');
 const settings={providers:[{label:'Vendor',kind:'anthropic',apiKey:'sk-secret-value',models:[{id:'some-model'}]}],defaultModel:'',fallbackModel:'',limits:{perHour:10,monthlyTokens:0},enabled:true};
 const first=createAi(s,{secret:'a'.repeat(64)});
 first.saveConfig(settings);
 const saved=first.publicConfig().providers.find(p=>!p.env);
 assert.equal(saved.keySet,true);
 assert.equal(saved.keyBroken,false);

 // Same database, different AI_SETTINGS_KEY - what a lost or regenerated key file looks like.
 const after=createAi(s,{secret:'b'.repeat(64)}).publicConfig().providers.find(p=>!p.env);
 assert.equal(after.keySet,false,'it cannot be used');
 assert.equal(after.keyBroken,true,'but the manager is told it is unreadable, not absent');
 s.close();
});

test('behind a trusted proxy each client IP gets its own login allowance',async()=>{
 const s=new Store(':memory:'),a=createApp(s,{trustProxy:1}).listen(0,'127.0.0.1');
 await new Promise(r=>a.on('listening',r));
 const url='http://127.0.0.1:'+a.address().port+'/api/login';
 const attempt=ip=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json','X-Forwarded-For':ip},body:JSON.stringify({email:'nobody@example.com',password:'wrong'})}).then(r=>r.status);
 try{
  for(let i=0;i<15;i++)assert.equal(await attempt('203.0.113.9'),401);
  assert.equal(await attempt('203.0.113.9'),429,'the noisy client is limited');
  assert.equal(await attempt('198.51.100.7'),401,'a different client is not locked out with them');
 }finally{await new Promise(r=>a.close(r));s.close()}
});

test('login: unknown account and wrong password are indistinguishable; sign-up needs 12 characters',async()=>{
 const post=(path,body)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const a=await post('/api/login',{email:'ghost@example.com',password:'whatever'}),b=await post('/api/login',{email:'harish@fixl.test',password:'wrong'});
 assert.equal(a.status,401);assert.equal(b.status,401);
 assert.deepEqual(await a.json(),await b.json());
 const s=new Store(':memory:'),app=createApp(s,{allowSelfRegistration:true}).listen(0,'127.0.0.1');await new Promise(r=>app.on('listening',r));
 try{const u='http://127.0.0.1:'+app.address().port+'/api/register';
  const short=await fetch(u,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'A',email:'a@example.org',password:'Password123'})});
  assert.equal(short.status,400);
 }finally{await new Promise(r=>app.close(r));s.close()}
});

test('unauthenticated requests cannot make the server buffer big bodies',async()=>{
 const big=JSON.stringify({email:'a@example.com',password:'x'.repeat(40000)});
 assert.equal((await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:big})).status,413);
 const mcp=await fetch(base+'/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pad:'x'.repeat(3_000_000)})});
 assert.equal(mcp.status,401);
 // Signed-in routes still accept large documents.
 const ok=await req('/artifacts',mgr,'POST',{projectId:'hephestia',title:'Large',content:{type:'text',source:'y'.repeat(1_500_000)}});
 assert.equal(ok.status,201);
});

test('security headers: HSTS over HTTPS cookies, and a CSP on the app shell',async()=>{
 const s=new Store(':memory:'),a=createApp(s,{secureCookie:true}).listen(0,'127.0.0.1');await new Promise(r=>a.on('listening',r));
 try{const root='http://127.0.0.1:'+a.address().port;
  assert.match((await fetch(root+'/api/health')).headers.get('strict-transport-security')||'',/max-age=\d+/);
  assert.equal((await fetch(base+'/api/health')).headers.get('strict-transport-security'),null,'no HSTS on plain-HTTP local use');
  if(existsSync(new URL('../dist/index.html',import.meta.url))){
   const csp=(await fetch(base+'/')).headers.get('content-security-policy')||'';
   for(const d of ["object-src 'none'","base-uri 'none'","frame-ancestors 'none'"])assert.ok(csp.includes(d),'CSP missing '+d);
   assert.equal((await fetch(base+'/api/health')).headers.get('content-security-policy'),null,'API responses do not carry the page policy');
  }
 }finally{await new Promise(r=>a.close(r));s.close()}
});

test('maintenance prunes only data that is stale, and keeps recent evidence',async()=>{
 const s=new Store(':memory:');
 const old=new Date(Date.now()-40*86400000).toISOString(),fresh=new Date().toISOString();
 s.run('INSERT INTO webhook_events VALUES(?,?,?,?,?)','old','o/r','main','a',old);s.run('INSERT INTO webhook_events VALUES(?,?,?,?,?)','new','o/r','main','b',fresh);
 s.run('INSERT INTO tokens VALUES(?,?,?,?,?,?)','t1','h1','manager','expired',fresh,1);
 s.run("INSERT INTO repositories(id,project_id,owner,repository,branch,created) VALUES('r1','hephestia','o','r','main',?)",fresh);
 for(let i=0;i<60;i++)s.run('INSERT INTO evidence_snapshots VALUES(?,?,?,?,?)','s'+i,'r1','manager',new Date(Date.now()-i*60000).toISOString(),'{}');
 s.maintain();
 assert.deepEqual(s.all('SELECT id FROM webhook_events').map(r=>r.id),['new']);
 assert.equal(s.get('SELECT count(*) n FROM tokens').n,0);
 assert.equal(s.get('SELECT count(*) n FROM evidence_snapshots').n,50);
 assert.ok(s.get("SELECT 1 FROM evidence_snapshots WHERE id='s0'"),'the newest snapshot survives');
 assert.equal(s.get('SELECT count(*) n FROM versions').n>0,true,'documents are untouched');
 s.close();
});

test('a conversation returns only its latest 500 messages, in order',async()=>{
 const dm=(await req('/conversations',harish,'POST',{kind:'dm',userId:'manager'})).data;
 const t0=Date.now();
 for(let i=0;i<600;i++)store.run('INSERT INTO messages VALUES(?,?,?,?,?)','m'+i,dm.id,'harish','msg '+i,new Date(t0+i).toISOString());
 const got=(await req(`/conversations/${dm.id}/messages`,harish)).data;
 assert.equal(got.length,500);
 assert.equal(got[0].body,'msg 100');assert.equal(got[499].body,'msg 599');
});
