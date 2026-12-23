import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../server/store.mjs';
import {createApp} from '../server/index.mjs';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
let store,server,base,employee,manager,token,cookie;
before(async()=>{store=new Store(':memory:');server=createApp(store).listen(0,'127.0.0.1');await new Promise(r=>server.on('listening',r));base='http://127.0.0.1:'+server.address().port;employee=await login('harish');manager=await login('arjun')});
after(async()=>{await new Promise(r=>server.close(r));store.close()});
async function login(name){const r=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:name+'@fixl.test',password:'FixlDemo!2026'})});assert.equal(r.status,200);return {user:await r.json(),cookie:r.headers.get('set-cookie').split(';')[0]}}
async function req(path,who,method='GET',body,bearer){const r=await fetch(base+'/api'+path,{method,headers:{...(who?{Cookie:who.cookie}:{}),...(bearer?{Authorization:'Bearer '+bearer}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,data:await r.json()}}
test('authentication, employee project and role boundaries',async()=>{assert.equal((await req('/projects')).status,401);assert.equal((await req('/projects',employee)).data.length,1);assert.equal((await req('/projects/neith',employee)).status,403);assert.equal((await req('/artifacts/neith-tracker',employee)).status,403);assert.equal((await req('/reviews',employee)).status,403);assert.equal((await req('/projects',manager)).data.length,5);assert.equal((await req('/users',manager)).data.length,10)});
test('draft → submit → manager publish; original history persists',async()=>{const d=(await req('/artifacts/hephestia-tracker',employee)).data;const body={content:structuredClone(d.published.content),baseVersionId:d.published.id,summary:'Verified sample test',evidence:['test fixture'],origin:'manual'};body.content.rows[0].progress=80;const r=await req('/artifacts/hephestia-tracker/drafts',employee,'POST',body);assert.equal(r.status,201);const draft=r.data;const p='/artifacts/hephestia-tracker/versions/'+draft.id;assert.equal((await req(p+'/review',employee,'POST',{action:'approve'})).status,403);assert.equal((await req(p+'/submit',employee,'POST',{})).status,200);assert.equal((await req('/artifacts/hephestia-tracker',employee)).data.published.content.rows[0].progress,72);assert.equal((await req(p+'/review',manager,'POST',{action:'approve',note:'test approved'})).status,200);const latest=(await req('/artifacts/hephestia-tracker',employee)).data;assert.equal(latest.published.content.rows[0].progress,80);assert.equal((await req('/artifacts/hephestia-tracker/versions/'+d.published.id,employee)).data.content.rows[0].progress,72);assert.equal((await req('/artifacts/hephestia-tracker/drafts',employee,'POST',body)).status,409)});
test('stale review cannot overwrite published version; requested changes rebase',async()=>{const d=(await req('/artifacts/hephestia-tracker',manager)).data;const stale=d.versions.find(v=>v.state==='review');const p='/artifacts/hephestia-tracker/versions/'+stale.id;assert.equal((await req(p+'/review',manager,'POST',{action:'approve'})).status,409);assert.equal((await req(p+'/review',manager,'POST',{action:'changes',note:'Rebase on latest'})).status,200);const revised=await req(p,employee,'PUT',{content:d.published.content,baseVersionId:d.published.id,summary:'Rebased',evidence:[],origin:'manual'});assert.equal(revised.status,200);assert.equal(revised.data.state,'draft')});
test('import HTML, submit, publish, restore as new draft',async()=>{const r=await req('/artifacts',employee,'POST',{projectId:'hephestia',title:'Imported HTML',content:{type:'html',source:'<html><h1>Test artifact</h1></html>'}});assert.equal(r.status,201);const {artifact,version}=r.data;const p='/artifacts/'+artifact.id+'/versions/'+version.id;assert.equal((await req(p+'/submit',employee,'POST',{})).status,200);assert.equal((await req(p+'/review',manager,'POST',{action:'approve'})).status,200);const restore=await req(p+'/restore',manager,'POST',{});assert.equal(restore.status,200);assert.equal(restore.data.state,'draft');assert.equal(restore.data.content.source,version.content.source)});
test('integration token scope, protocol handshake and real MCP read/draft/submit',async()=>{token=(await req('/tokens',employee,'POST',{label:'MCP test'})).data.token;assert.equal((await req('/projects',null,'GET',null,token)).status,200);assert.equal((await req('/tokens',null,'GET',null,token)).status,403);const client=new Client({name:'test',version:'1.0.0'});const transport=new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+token}}});await client.connect(transport);const list=await client.listTools();assert(list.tools.some(t=>t.name==='create_draft'));assert(!list.tools.some(t=>t.name.includes('publish')));const p=await client.callTool({name:'list_projects',arguments:{}});assert.equal(JSON.parse(p.content[0].text).length,1);const d=await client.callTool({name:'get_artifact',arguments:{artifactId:'hephestia-tracker'}});const detail=JSON.parse(d.content[0].text);const result=await client.callTool({name:'create_draft',arguments:{artifactId:'hephestia-tracker',content:detail.published.content,baseVersionId:detail.published.id,summary:'MCP test draft',evidence:['Test only']}});assert(!result.isError,result.content[0].text);const v=JSON.parse(result.content[0].text);assert.equal(v.origin,'claude');const s=await client.callTool({name:'submit_for_review',arguments:{artifactId:'hephestia-tracker',versionId:v.id}});assert.equal(JSON.parse(s.content[0].text).state,'review');await client.close();const tokens=(await req('/tokens',employee)).data;await req('/tokens/'+tokens[0].id,employee,'DELETE');assert.equal((await req('/projects',null,'GET',null,token)).status,401)});
test('manager integration token cannot approve',async()=>{const t=(await req('/tokens',manager,'POST',{label:'manager token'})).data.token;const q=(await req('/reviews',manager)).data[0];assert.equal((await req('/artifacts/'+q.artifact_id+'/versions/'+q.id+'/review',null,'POST',{action:'approve'},t)).status,403)});
test('database survives close and reopen',()=>{const dir=mkdtempSync(join(tmpdir(),'fixl-db-'));const f=join(dir,'test.sqlite');let s=new Store(f);const user=s.publicUser(s.get("SELECT * FROM users WHERE id='harish'"));const created=s.createArtifact(user,'hephestia','Persistence test',{type:'text',source:'saved content'});s.close();s=new Store(f);assert.equal(s.version(user,created.artifact.id,created.version.id).content.source,'saved content');s.close();rmSync(dir,{recursive:true,force:true})});

test('a document up to 2 MB imports, and anything larger is refused at both ends',async()=>{
 // The old cap was 500 KB, which turned away ordinary saved web pages.
 const big='<!doctype html><title>Big</title><p>'+'x'.repeat(1_500_000)+'</p>';
 const ok=await req('/artifacts',manager,'POST',{projectId:'hephestia',title:'Large import',content:{type:'html',source:big}});
 assert.equal(ok.status,201,'a 1.5 MB document must import');
 const back=await req('/artifacts/'+ok.data.artifact.id+'/versions/'+ok.data.version.id,manager);
 assert.equal(back.data.content.source.length,big.length,'it comes back whole');

 // Past the cap the schema refuses it rather than storing a truncated document.
 const huge='<!doctype html><p>'+'x'.repeat(2_200_000)+'</p>';
 const no=await req('/artifacts',manager,'POST',{projectId:'hephestia',title:'Too large',content:{type:'html',source:huge}});
 assert.equal(no.status,400,'past 2 MB must be refused');
});

test('an integration token cannot create or read share links',async()=>{
 // Sharing publishes a document outside the app, so it stays a session-only action,
 // exactly like publishing. The allowlist in the auth middleware enforces this.
 // Mint a fresh token: an earlier test deactivates an account, which revokes tokens.
 const t=(await req('/tokens',manager,'POST',{label:'share scope test'})).data.token;
 assert.equal((await req('/projects',null,'GET',null,t)).status,200,'the token itself works');
 assert.equal((await req('/artifacts/hephestia-tracker/shares',null,'POST',{},t)).status,403);
 assert.equal((await req('/artifacts/hephestia-tracker/shares',null,'GET',undefined,t)).status,403);
});
