import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {generateKeyPair,exportJWK,SignJWT,decodeJwt,decodeProtectedHeader} from 'jose';
import {Store} from '../server/store.mjs';
import {createApp} from '../server/index.mjs';
const jwtSecret='a'.repeat(64), clientId='test-client.apps.googleusercontent.com', clientSecret='mock-only-secret';
let store,server,base,keyPair,wrongPair,jwk,googleIdentity,expected,exchangeCount=0,managerCookie;
const rawCookie=(name,value)=>name+'='+value;
function cookies(response){const result={};for(const s of response.headers.getSetCookie()){const first=s.split(';')[0],i=first.indexOf('=');result[first.slice(0,i)]=first.slice(i+1)}return result}
const header=cs=>Object.entries(cs).map(([k,v])=>rawCookie(k,v)).join('; ');
const hash=s=>createHash('sha256').update(s).digest('hex');
const request=(url,{method='GET',cookie,body,headers={}}={})=>fetch(base+url,{method,headers:{...headers,...(cookie?{Cookie:cookie}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:'manual'});
before(async()=>{
 keyPair=await generateKeyPair('RS256');wrongPair=await generateKeyPair('RS256');
 jwk={...await exportJWK(keyPair.publicKey),kid:'mock-google-key',alg:'RS256',use:'sig'};
 store=new Store(':memory:');store.addUser({name:'Google employee',email:'worker@example.org',role:'employee',password:'TestEmployee!123'});store.addUser({name:'Other Google employee',email:'other@example.org',role:'employee',password:'TestEmployee!123'});
 const fetcher=async(url,opts)=>{
  if(String(url)==='https://www.googleapis.com/oauth2/v3/certs')return Response.json({keys:[jwk]});
  assert.equal(String(url),'https://oauth2.googleapis.com/token');exchangeCount++;
  assert.equal(opts.body.get('client_id'),clientId);assert.equal(opts.body.get('client_secret'),clientSecret);assert.equal(opts.body.get('code'),'fixture-code');
  assert.equal(opts.body.get('redirect_uri'),'http://localhost:5050/api/auth/google/callback');
  assert.equal(createHash('sha256').update(opts.body.get('code_verifier')).digest('base64url'),expected.searchParams.get('code_challenge'));
  const claims={email:'worker@example.org',email_verified:true,hd:'example.org',nonce:expected.searchParams.get('nonce'),...googleIdentity};
  const id_token=await new SignJWT(claims).setProtectedHeader({alg:'RS256',kid:'mock-google-key'}).setIssuer('https://accounts.google.com').setAudience(googleIdentity.testAudience||clientId).setSubject(googleIdentity.testSubject||'google-worker-sub').setIssuedAt().setExpirationTime('5m').sign(googleIdentity.invalidSignature?wrongPair.privateKey:keyPair.privateKey);
  return Response.json({id_token,access_token:'DO_NOT_STORE'});
 };
 server=createApp(store,{jwtSecret,google:{clientId,clientSecret,redirectUri:'http://localhost:5050/api/auth/google/callback',allowedDomain:'example.org',fetcher}}).listen(0,'127.0.0.1');
 await new Promise(r=>server.on('listening',r));base='http://127.0.0.1:'+server.address().port;
 const m=await request('/api/login',{method:'POST',body:{email:'arjun@fixl.test',password:'FixlDemo!2026'}});managerCookie=header(cookies(m));
});
after(async()=>{await new Promise(r=>server.close(r));store.close()});
async function login(){const r=await request('/api/login',{method:'POST',body:{email:'harish@fixl.test',password:'FixlDemo!2026'}});assert.equal(r.status,200);return {res:r,cs:cookies(r)}}
test('password login issues HS256 JWT and independent HttpOnly refresh cookie; no credentials in JSON',async()=>{
 const {res,cs}=await login();const u=await res.json();assert.equal(u.id,'harish');assert(!('token' in u));assert(!('password' in u));
 const p=decodeJwt(cs.fixl_session);assert.equal(decodeProtectedHeader(cs.fixl_session).alg,'HS256');assert.equal(p.sub,'harish');assert.equal(p.kind,'web_access');assert.equal(p.exp-p.iat,900);assert.equal(p.sid,hash(cs.fixl_refresh));assert.notEqual(p.sid,cs.fixl_refresh);
 for(const c of res.headers.getSetCookie()){assert.match(c,/HttpOnly/i);assert.match(c,/SameSite=Strict/i)}
 assert.equal((await request('/api/me',{cookie:header(cs)})).status,200);
 assert.equal((await request('/api/users',{cookie:header(cs)})).status,403);
 assert.equal((await request('/api/me',{headers:{Authorization:'Bearer '+cs.fixl_session}})).status,401);
 assert.equal((await request('/api/me',{cookie:rawCookie('fixl_session',cs.fixl_refresh)})).status,401);
});
test('JWT validation rejects tampering, expiry, wrong audience and scope; refresh preserves session deadline',async()=>{
 const {cs}=await login();const p=decodeJwt(cs.fixl_session),parts=cs.fixl_session.split('.');parts[2]=(parts[2][0]==='a'?'b':'a')+parts[2].slice(1);
 assert.equal((await request('/api/me',{cookie:rawCookie('fixl_session',parts.join('.'))})).status,401);
 const sign=async(overrides)=>new SignJWT({...p,...overrides}).setProtectedHeader({alg:'HS256',typ:'JWT'}).sign(Buffer.from(jwtSecret,'hex'));
 for(const claims of [{exp:Math.floor(Date.now()/1000)-1},{aud:'other'},{kind:'other'},{sub:'manager'}])assert.equal((await request('/api/me',{cookie:rawCookie('fixl_session',await sign(claims))})).status,401);
 const expiry=store.get('SELECT expires FROM sessions WHERE hash=?',p.sid).expires;
 const refresh=await request('/api/auth/refresh',{method:'POST',cookie:rawCookie('fixl_refresh',cs.fixl_refresh),body:{}});assert.equal(refresh.status,200);assert.equal(store.get('SELECT expires FROM sessions WHERE hash=?',p.sid).expires,expiry);
 assert.equal((await request('/api/me',{cookie:header(cookies(refresh))})).status,200);
 assert.equal((await request('/api/auth/refresh',{method:'POST',cookie:rawCookie('fixl_refresh',p.sid),body:{}})).status,401);
 assert.equal((await request('/api/auth/refresh',{method:'POST',cookie:header(cs),body:{},headers:{Origin:'https://evil.example'}})).status,403);
});
test('logging out revokes access and refresh; deactivation revokes old JWT immediately',async()=>{
 const {cs}=await login();assert.equal((await request('/api/logout',{method:'POST',cookie:header(cs),body:{}})).status,200);
 assert.equal((await request('/api/me',{cookie:header(cs)})).status,401);
 assert.equal((await request('/api/auth/refresh',{method:'POST',cookie:header(cs),body:{}})).status,401);
 const again=await login();assert.equal((await request('/api/users/harish',{method:'PATCH',cookie:managerCookie,body:{active:false}})).status,200);
 assert.equal((await request('/api/me',{cookie:header(again.cs)})).status,401);
 assert.equal((await request('/api/auth/refresh',{method:'POST',cookie:header(again.cs),body:{}})).status,401);
 await request('/api/users/harish',{method:'PATCH',cookie:managerCookie,body:{active:true}});
});
async function start(identity={}){
 googleIdentity=identity;
 const r=await request('/api/auth/google/start');assert.equal(r.status,302);expected=new URL(r.headers.get('location'));assert.equal(expected.origin,'https://accounts.google.com');assert.equal(expected.searchParams.get('response_type'),'code');assert.equal(expected.searchParams.get('code_challenge_method'),'S256');assert.equal(expected.searchParams.get('scope'),'openid email profile');
 return {state:expected.searchParams.get('state'),cookie:header(cookies(r))};
}
const callback=(s,extra={})=>request('/api/auth/google/callback?'+new URLSearchParams({state:s.state,code:'fixture-code',...extra}),{cookie:s.cookie});
const failed=r=>{assert.equal(r.status,303);assert(new URL(r.headers.get('location')).searchParams.has('google_error'));assert(!cookies(r).fixl_session)};
test('Google authorization code + PKCE, verified ID token, allowlisted employee and subject binding',async()=>{
 const s=await start();const r=await callback(s);assert.equal(r.status,303);assert.equal(r.headers.get('location'),'http://localhost:5050/');
 const cs=cookies(r);assert(cs.fixl_session&&cs.fixl_refresh);const who=await request('/api/me',{cookie:header(cs)});assert.equal(who.status,200);const u=await who.json();assert.equal(u.email,'worker@example.org');assert.equal(u.role,'employee');assert.equal(u.googleConnected,true);
 assert.equal((await request('/api/users',{cookie:header(cs)})).status,403);assert.deepEqual(await (await request('/api/projects',{cookie:header(cs)})).json(),[]);
 assert.equal(store.get('SELECT google_sub FROM users WHERE email=?','worker@example.org').google_sub,'google-worker-sub');
 failed(await callback(s)); // one-time state/code
 const mismatch=await start({testSubject:'different-subject'});failed(await callback(mismatch));
 const conflict=await start({email:'other@example.org'});failed(await callback(conflict));
});
test('Google rejects CSRF, unverified accounts, forged ID tokens, wrong audience/nonce, unassigned/domain mismatch',async()=>{
 const s=await start(),count=exchangeCount;failed(await callback(s,{state:'x'.repeat(64)}));assert.equal(exchangeCount,count);
 for(const claims of [{email_verified:false},{invalidSignature:true},{testAudience:'wrong-audience'},{nonce:'bad'},{email:'unknown@example.org'},{hd:'other.org'},{email:'arjun@fixl.test',hd:'fixl.test'}]){
  const p=await start(claims);failed(await callback(p));
 }
 store.run("UPDATE users SET active=0 WHERE email='worker@example.org'");const inactive=await start();failed(await callback(inactive));
 store.run("UPDATE users SET active=1 WHERE email='worker@example.org'");
});
test('production JWT secret and Google callback configuration must be valid',()=>{
 assert.throws(()=>createApp(store,{demo:false}),/JWT_SECRET/);
 assert.throws(()=>createApp(store,{jwtSecret:'weak'}),/JWT_SECRET/);
 assert.throws(()=>createApp(store,{google:{clientId}}),/GOOGLE_CLIENT_ID/);
 assert.throws(()=>createApp(store,{google:{clientId,clientSecret,redirectUri:'http://untrusted.example/api/auth/google/callback'}}),/GOOGLE_REDIRECT_URI/);
});
test('self-registration is opt-in, creates only employees, logs in, and enforces uniqueness',async()=>{
 const disabled=await request('/api/register',{method:'POST',body:{name:'X',email:'nope@example.org',password:'Password1234'}});
 assert.equal(disabled.status,403); // off by default on the shared server
 const s2=new Store(':memory:',{demo:false,adminEmail:'admin@example.org',adminPassword:'AdminPass!2026'});
 const app=createApp(s2,{jwtSecret,allowSelfRegistration:true}).listen(0,'127.0.0.1');
 await new Promise(r=>app.on('listening',r));const b2='http://127.0.0.1:'+app.address().port;
 const post=(p,body)=>fetch(b2+p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'manual'});
 const health=await (await fetch(b2+'/api/health')).json();assert.equal(health.selfRegistration,true);
 const r=await post('/api/register',{name:'Self User',email:'Self@Example.org',password:'Password1234'});
 assert.equal(r.status,201);const u=await r.json();assert.equal(u.role,'employee');assert.equal(u.email,'self@example.org');assert(!('password' in u));
 const cs=r.headers.getSetCookie().map(s=>s.split(';')[0]).join('; ');assert.match(cs,/fixl_session=/);
 const me=await fetch(b2+'/api/me',{headers:{Cookie:cs}});assert.equal(me.status,200);assert.equal((await me.json()).role,'employee');
 assert.equal((await post('/api/register',{name:'Dup',email:'self@example.org',password:'Password1234'})).status,409);
 assert.equal((await post('/api/register',{name:'Short',email:'short@example.org',password:'short'})).status,400);
 // role cannot be elevated via the payload
 const sneaky=await post('/api/register',{name:'Sneaky',email:'sneaky@example.org',password:'Password1234',role:'manager'});
 assert.equal((await sneaky.json()).role,'employee');
 await new Promise(r=>app.close(r));s2.close();
});
