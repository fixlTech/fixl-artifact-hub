// Connecting Claude Code (or any desktop MCP client) with no token: discovery, registration, sign-in approval, and use.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {UnauthorizedError} from '@modelcontextprotocol/sdk/client/auth.js';
import {Store} from '../server/store.mjs';
import {createApp} from '../server/index.mjs';

const freePort=()=>new Promise(r=>{const s=createServer().listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p))})});
let store,server,base,port;
const KEY='b'.repeat(64);
async function start(extra={}){
 port=await freePort();store=new Store(':memory:');
 // Same shape as the options the server builds for itself on a loopback address: no fixed redirect list.
 server=createApp(store,{allowedOrigins:['http://127.0.0.1:'+port],oauthOptions:{publicUrl:'http://127.0.0.1:'+port,allowLocalTest:true,encryptionKey:KEY,redirectUris:[],...extra}}).listen(port,'127.0.0.1');
 await new Promise(r=>server.on('listening',r));base='http://127.0.0.1:'+port;
}
async function stop(){await new Promise(r=>server.close(r));store.close()}
async function login(name){const r=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:name+'@fixl.test',password:'FixlDemo!2026'})});assert.equal(r.status,200);return r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ')}
const register=(redirect,name='Claude Code')=>fetch(base+'/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({redirect_uris:[redirect],token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code'],client_name:name})});

// A stand-in for the browser step: open the authorize URL, then approve it the way the page's button would.
async function approve(authUrl,{sessionCookie,decision='allow-session',extra={}}={}){
 const page=await fetch(authUrl,{headers:sessionCookie?{Cookie:sessionCookie}:{}});assert.equal(page.status,200);
 const html=await page.text(),request=html.match(/name="request" value="([^"]+)"/)[1],nonce=page.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
 const res=await fetch(base+'/oauth/consent',{method:'POST',redirect:'manual',headers:{Cookie:[nonce,sessionCookie].filter(Boolean).join('; '),'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({request,decision,...extra})});
 return {html,status:res.status,location:res.headers.get('location'),text:res.status===303?'':await res.text()};
}

test('a desktop client connects end to end with no token, approving as the person already signed in',async()=>{
 await start();
 try{
  const cookie=await login('harish');
  const redirectUrl='http://127.0.0.1:'+(await freePort())+'/callback';
  let info,tokens,verifier,authUrl;
  const provider={
   get redirectUrl(){return redirectUrl},
   get clientMetadata(){return {client_name:'Claude Code',redirect_uris:[redirectUrl],grant_types:['authorization_code','refresh_token'],response_types:['code'],token_endpoint_auth_method:'none',scope:'artifacts'}},
   clientInformation:()=>info,saveClientInformation:i=>{info=i},tokens:()=>tokens,saveTokens:t=>{tokens=t},
   saveCodeVerifier:v=>{verifier=v},codeVerifier:()=>verifier,redirectToAuthorization:u=>{authUrl=u},
  };
  const open=()=>new StreamableHTTPClientTransport(new URL(base+'/mcp'),{authProvider:provider});
  // 1. First attempt: the server answers 401 with discovery metadata and the client sends the person to the browser.
  const transport=open();const client=new Client({name:'Claude Code',version:'1'});
  await assert.rejects(client.connect(transport),UnauthorizedError);
  assert.ok(authUrl,'the client was sent to the authorization page');
  assert.equal(new URL(authUrl).searchParams.get('redirect_uri'),redirectUrl,'a random local port is accepted');
  // 2. The person is already signed in to Fixl in the browser: one click approves, no password involved.
  const r=await approve(authUrl.href,{sessionCookie:cookie});
  assert.match(r.html,/Authorize as Harish/);assert.equal(r.status,303,r.text);
  const code=new URL(r.location).searchParams.get('code');assert.ok(code);assert.ok(r.location.startsWith(redirectUrl));
  // 3. The client trades the code for tokens and connects.
  await transport.finishAuth(code);
  const c2=new Client({name:'Claude Code',version:'1'});await c2.connect(open());
  const me=JSON.parse((await c2.callTool({name:'get_my_identity',arguments:{}})).content[0].text);
  assert.equal(me.email,'harish@fixl.test');
  const names=(await c2.listTools()).tools.map(t=>t.name);assert.ok(names.includes('patch_artifact')&&!names.some(n=>/publish|approve/.test(n)));
  // The connection shows up in the app, where the person can disconnect it.
  const conns=await (await fetch(base+'/api/oauth/connections',{headers:{Cookie:cookie}})).json();assert.equal(conns.length,1);
  await c2.close();
 }finally{await stop()}
});

test('loopback redirects on any port are accepted; other addresses are not',async()=>{
 await start();
 try{
  for(const ok of ['http://127.0.0.1:51789/callback','http://localhost:3118/cb','http://127.0.0.1/callback'])assert.equal((await register(ok)).status,201,ok);
  for(const bad of ['https://untrusted.example/callback','http://evil.example:8080/cb','http://127.0.0.1.evil.example/cb','http://user:pw@127.0.0.1:9/cb','http://127.0.0.1:9/cb#frag','ftp://127.0.0.1/cb','javascript:alert(1)'])assert.equal((await register(bad)).status,400,bad);
 }finally{await stop()}
});

test('the page offers one-click approval only to someone who is signed in, and never without a session',async()=>{
 await start();
 try{
  const client=await (await register('http://127.0.0.1:50111/callback')).json();
  const url=()=>{const u=new URL(base+'/authorize');for(const [k,v] of Object.entries({client_id:client.client_id,response_type:'code',redirect_uri:'http://127.0.0.1:50111/callback',code_challenge:'a'.repeat(43),code_challenge_method:'S256',scope:'artifacts',resource:base+'/mcp'}))u.searchParams.set(k,v);return u.href};
  const anon=await approve(url(),{decision:'allow-session'});
  assert.doesNotMatch(anon.html,/Authorize as/);assert.match(anon.html,/not your Claude password/);
  assert.equal(anon.status,401,'one-click approval without a Fixl session is refused');
  // A signed-in person sees the one-click button, and the page names where the result will be sent.
  const cookie=await login('arjun');
  const signed=await approve(url(),{sessionCookie:cookie,decision:'deny'});
  assert.match(signed.html,/Authorize as Arjun/);assert.match(signed.html,/127\.0\.0\.1:50111/);
  assert.equal(signed.status,303);assert.equal(new URL(signed.location).searchParams.get('error'),'access_denied');
  // The password route still works for someone who is not signed in.
  const typed=await approve(url(),{decision:'allow',extra:{email:'harish@fixl.test',password:'FixlDemo!2026'}});
  assert.equal(typed.status,303,typed.text);assert.ok(new URL(typed.location).searchParams.get('code'));
  const wrong=await approve(url(),{decision:'allow',extra:{email:'harish@fixl.test',password:'wrong-password'}});
  assert.equal(wrong.status,401);
 }finally{await stop()}
});

test('an approval cannot be forged from another site: it needs the page\'s own request id and cookie',async()=>{
 await start();
 try{
  const client=await (await register('http://127.0.0.1:50222/callback')).json();
  const u=new URL(base+'/authorize');for(const [k,v] of Object.entries({client_id:client.client_id,response_type:'code',redirect_uri:'http://127.0.0.1:50222/callback',code_challenge:'a'.repeat(43),code_challenge_method:'S256',scope:'artifacts',resource:base+'/mcp'}))u.searchParams.set(k,v);
  const cookie=await login('harish');
  const page=await fetch(u,{headers:{Cookie:cookie}});const request=(await page.text()).match(/name="request" value="([^"]+)"/)[1];
  // The attacker knows nothing but the victim's session riding along: no nonce cookie, so no approval.
  const forged=await fetch(base+'/oauth/consent',{method:'POST',redirect:'manual',headers:{Cookie:cookie,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({request,decision:'allow-session'})});
  assert.equal(forged.status,400);
 }finally{await stop()}
});

test('a hosted server can switch the loopback rule off and keep its fixed redirect list',async()=>{
 await start({allowLoopback:false,redirectUris:['https://claude.ai/api/mcp/auth_callback']});
 try{
  assert.equal((await register('http://127.0.0.1:51789/callback')).status,400);
  assert.equal((await register('https://claude.ai/api/mcp/auth_callback')).status,201);
 }finally{await stop()}
});
