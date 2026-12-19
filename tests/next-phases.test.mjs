import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac} from 'node:crypto';
import {Store} from '../server/store.mjs';
import {createApp} from '../server/index.mjs';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
let store,server,base,emp,mgr,other;
const fetcher=async(url,opts)=>{assert.equal(url.origin,'https://api.github.com');assert.equal(opts.headers.Authorization,'Bearer test-only-token');assert.equal(url.searchParams.get('sha'),'main');return new Response(JSON.stringify([{sha:'a'.repeat(40),commit:{message:'Implement artifact view\nMore text',committer:{date:'2026-12-19T00:00:00Z'},author:{name:'Tester'}},author:{login:'tester'}}]),{status:200,headers:{'Content-Type':'application/json'}})};
before(async()=>{store=new Store(':memory:');server=createApp(store,{allowedOrigins:['http://127.0.0.1:5050'],github:{token:'test-only-token',allowlist:['demo/private'],fetcher},webhookSecret:'test-only-webhook',oauthOptions:{publicUrl:'http://127.0.0.1:5050',allowLocalTest:true,encryptionKey:'a'.repeat(64),redirectUris:['http://127.0.0.1:7777/callback']}}).listen(0,'127.0.0.1');await new Promise(r=>server.on('listening',r));base='http://127.0.0.1:'+server.address().port;emp=await login('harish');mgr=await login('arjun');other=await login('narendra')});
after(async()=>{await new Promise(r=>server.close(r));store.close()});
async function login(name,password='FixlDemo!2026'){const r=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:name+'@fixl.test',password})});assert.equal(r.status,200);return {cookie:r.headers.get('set-cookie').split(';')[0],user:await r.json()}}
async function req(path,user,method='GET',body,bearer){const r=await fetch(base+'/api'+path,{method,headers:{...(user?{Cookie:user.cookie}:{}),...(bearer?{Authorization:'Bearer '+bearer}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,data:await r.json()}}
test('OAuth metadata, DCR callback allowlist, consent, PKCE exchange, scoped MCP and revocation',async()=>{
 const unauthorized=await fetch(base+'/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});assert.equal(unauthorized.status,401);assert.match(unauthorized.headers.get('www-authenticate'),/resource_metadata="https?:\/\/[^"]*oauth-protected-resource[^"]*"/);
 const meta=await (await fetch(base+'/.well-known/oauth-authorization-server')).json();assert.equal(meta.code_challenge_methods_supported[0],'S256');assert.ok(meta.registration_endpoint);
 const register=redirect=>fetch(base+'/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({redirect_uris:[redirect],token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code'],client_name:'Claude test'})});
 assert.equal((await register('https://untrusted.example/callback')).status,400);
 const reg=await register('http://127.0.0.1:7777/callback');assert.equal(reg.status,201,await reg.clone().text());const client=await reg.json();
 const verifier='a'.repeat(64),challenge=createHash('sha256').update(verifier).digest('base64url');
 const params=new URLSearchParams({client_id:client.client_id,response_type:'code',redirect_uri:'http://127.0.0.1:7777/callback',code_challenge:challenge,code_challenge_method:'S256',scope:'artifacts',state:'test-state',resource:'http://127.0.0.1:5050/mcp'});
 const page=await fetch(base+'/authorize?'+params);assert.equal(page.status,200);const html=await page.text(),request=html.match(/name="request" value="([^"]+)"/)[1],cookie=page.headers.get('set-cookie').split(';')[0];assert.match(html,/not your Claude password/);
 const respond=()=>fetch(base+'/oauth/consent',{method:'POST',headers:{Cookie:cookie,Origin:'https://claude.ai','Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({request,decision:'allow',email:'harish@fixl.test',password:'FixlDemo!2026'}),redirect:'manual'});
 const result=await respond();assert.equal(result.status,303,await result.clone().text());const redirect=new URL(result.headers.get('location'));assert.equal(redirect.searchParams.get('state'),'test-state');const code=redirect.searchParams.get('code');assert.ok(code);assert.equal((await respond()).status,400);
 const exchange=(verifier)=>fetch(base+'/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',client_id:client.client_id,code,code_verifier:verifier,redirect_uri:'http://127.0.0.1:7777/callback',resource:'http://127.0.0.1:5050/mcp'})});
 assert.equal((await exchange('b'.repeat(64))).status,400);
 const issued=await exchange(verifier);assert.equal(issued.status,200,await issued.clone().text());const t=await issued.json();assert.equal((await exchange(verifier)).status,400);
 assert.equal((await req('/projects',null,'GET',null,t.access_token)).data.length,1);assert.equal((await req('/projects/neith',null,'GET',null,t.access_token)).status,403);assert.equal((await req('/users',null,'GET',null,t.access_token)).status,403);
 const mcp=new Client({name:'OAuth client test',version:'1.0.0'});await mcp.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+t.access_token}}}));const listed=await mcp.callTool({name:'list_projects',arguments:{}});assert.equal(JSON.parse(listed.content[0].text).length,1);await mcp.close();
 const refresh=await fetch(base+'/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',client_id:client.client_id,refresh_token:t.refresh_token})});assert.equal(refresh.status,200);const rotated=await refresh.json();assert.equal((await req('/projects',null,'GET',null,t.access_token)).status,401);assert.equal((await req('/projects',null,'GET',null,rotated.access_token)).status,200);
 const connections=(await req('/oauth/connections',emp)).data;assert.equal(connections.length,1);await req('/oauth/connections/'+connections[0].id,emp,'DELETE');assert.equal((await req('/projects',null,'GET',null,rotated.access_token)).status,401);
});
test('repository evidence from mocked GitHub request; authorization, rate limit and MCP scope',async()=>{
 const p='/projects/hephestia/repositories';const r=await req(p,mgr,'POST',{owner:'demo',repository:'private',branch:'main'});assert.equal(r.status,201);assert.equal((await req(p,emp,'POST',{owner:'demo',repository:'private',branch:'main'})).status,403);
 const path=p+'/'+r.data.id;assert.equal((await req(path+'/refresh',other,'POST',{})).status,403);const sync=await req(path+'/refresh',emp,'POST',{});assert.equal(sync.status,200);assert.equal(sync.data.payload.commits[0].sha,'a'.repeat(40));assert.equal((await req(path+'/refresh',emp,'POST',{})).status,429);assert.equal((await req(path+'/snapshots',emp)).data.length,1);
 const t=(await req('/tokens',emp,'POST',{label:'Evidence reader'})).data.token;assert.equal((await req(path+'/snapshots',null,'GET',null,t)).status,200);assert.equal((await req(path+'/refresh',null,'POST',{},t)).status,403);
 const denied=await req(p,mgr,'POST',{owner:'demo',repository:'not-allowlisted',branch:'main'});assert.equal((await req(p+'/'+denied.data.id+'/refresh',mgr,'POST',{})).status,403);
});
test('signed GitHub push webhook persists event and rejects invalid signatures',async()=>{
 const payload=JSON.stringify({repository:{full_name:'demo/private'},ref:'refs/heads/main',after:'b'.repeat(40)});
 const send=signature=>fetch(base+'/webhooks/github',{method:'POST',headers:{'Content-Type':'application/json','x-hub-signature-256':signature,'x-github-delivery':'demo-delivery','x-github-event':'push'},body:payload});
 assert.equal((await send('invalid')).status,401);const sig='sha256='+createHmac('sha256','test-only-webhook').update(payload).digest('hex');assert.equal((await send(sig)).status,200);assert.equal((await (await send(sig)).json()).duplicate,true);assert.equal((await req('/projects/hephestia/webhooks',emp)).data.length,1);
});
test('comments, in-app notifications, version attachment access and cloning',async()=>{
 const d=(await req('/artifacts/hephestia-tracker',emp)).data;
 const v=(await req('/artifacts/hephestia-tracker/drafts',emp,'POST',{content:d.published.content,baseVersionId:d.published.id,summary:'Collaboration test',origin:'manual'})).data;
 const p='/artifacts/hephestia-tracker/versions/'+v.id;
 const att=await req(p+'/attachments',emp,'POST',{filename:'test-evidence.txt',base64:Buffer.from('proof fixture').toString('base64')});assert.equal(att.status,201);
 assert.equal((await req(p+'/attachments',other)).status,403);assert.equal((await req(p+'/comments',emp,'POST',{body:'Please review test evidence'})).status,201);
 assert.equal((await req(p+'/submit',emp,'POST',{})).status,200);assert.equal((await req(p+'/attachments',emp,'POST',{filename:'late.txt',base64:'dGVzdA=='})).status,409);
 const queue=await req('/notifications',mgr);assert(queue.data.some(n=>n.version_id===v.id));await req('/notifications/read',mgr,'POST',{});assert((await req('/notifications',mgr)).data.every(n=>n.read_at));
 assert.equal((await req(p+'/review',mgr,'POST',{action:'approve',note:'Approved test'})).status,200);
 assert((await req('/notifications',emp)).data.some(n=>n.version_id===v.id));const file=await fetch(base+'/api'+p+'/attachments/'+att.data.id,{headers:{Cookie:emp.cookie}});assert.equal(await file.text(),'proof fixture');assert.equal(file.headers.get('content-type'),'application/octet-stream');
 const newer=(await req('/artifacts/hephestia-tracker/drafts',emp,'POST',{content:d.published.content,baseVersionId:v.id,summary:'Preserve evidence'})).data;assert.equal((await req('/artifacts/hephestia-tracker/versions/'+newer.id+'/attachments',emp)).data.length,1);
});
test('password change revokes old sessions and tokens',async()=>{const t=(await req('/tokens',other,'POST',{label:'Old token'})).data.token;assert.equal((await req('/password',other,'POST',{current:'bad',next:'NewDemo!2026Abc'})).status,403);assert.equal((await req('/password',other,'POST',{current:'FixlDemo!2026',next:'NewDemo!2026Abc'})).status,200);assert.equal((await req('/projects',other)).status,401);assert.equal((await req('/projects',null,'GET',null,t)).status,401);assert((await login('narendra','NewDemo!2026Abc')).user)});
test('scheduled evidence refresh is manager-owned and consumes a durable due job',async()=>{
 const {runEvidenceJobs}=await import('../server/features.mjs');
 const r=(await req('/projects/hephestia/repositories',mgr,'POST',{owner:'demo',repository:'private',branch:'main'}));const repos=(await req('/projects/hephestia/repositories',mgr)).data;const repo=repos.find(x=>x.repository==='private');
 const path='/projects/hephestia/repositories/'+repo.id+'/schedule';const body={intervalMinutes:15,onPush:true,enabled:true};
 assert.equal((await req(path,emp,'PUT',body)).status,403);assert.equal((await req(path,mgr,'PUT',body)).status,200);
 store.run('UPDATE evidence_snapshots SET fetched=? WHERE repository_id=?','2026-01-01T00:00:00Z',repo.id);
 store.run('UPDATE repo_schedules SET next_run=? WHERE repository_id=?',Date.now()-1000,repo.id);
 const result=await runEvidenceJobs(store,{token:'test-only-token',allowlist:['demo/private'],fetcher});assert.equal(result[0].status,'success');
 assert.equal((await req('/projects/hephestia/schedules',emp)).data[0].last_status,'success');assert.equal((await runEvidenceJobs(store,{token:'test-only-token',allowlist:['demo/private'],fetcher})).length,0)
});
test('local Claude stdio bridge works with a personal token and correct identity',async()=>{
 const {StdioClientTransport}=await import('@modelcontextprotocol/sdk/client/stdio.js');
 const {fileURLToPath}=await import('node:url');
 const token=(await req('/tokens',emp,'POST',{label:'Stdio verification'})).data.token;
 const client=new Client({name:'stdio verification',version:'1.0.0'});
 const transport=new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('../server/mcp-stdio.mjs',import.meta.url))],env:{...process.env,FIXL_URL:base,FIXL_TOKEN:token}});
 await client.connect(transport);try{const r=await client.callTool({name:'get_my_identity',arguments:{}});assert.equal(JSON.parse(r.content[0].text).email,'harish@fixl.test');const p=await client.callTool({name:'list_projects',arguments:{}});assert.equal(JSON.parse(p.content[0].text).length,1)}finally{await client.close()}
});
