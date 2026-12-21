import {randomBytes,createHash} from 'node:crypto';
import {SignJWT,jwtVerify,createRemoteJWKSet,customFetch} from 'jose';
import {fail,hashToken,secret} from './store.mjs';

const ACCESS_SECONDS=15*60;
const ISSUER='fixl-artifact-hub', AUDIENCE='fixl-web';
export function readCookie(req,name){return (req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='))?.slice(name.length+1)}
export function createWebAuth(store,{jwtSecret,secureCookie=false,demo=true}={}){
 if(jwtSecret&&!/^[a-fA-F0-9]{64}$/.test(jwtSecret))throw Error('JWT_SECRET must be 64 hexadecimal characters (32 random bytes)');
 if(!jwtSecret&&!demo)throw Error('Set JWT_SECRET to 64 random hexadecimal characters for production');
 const key=jwtSecret?Buffer.from(jwtSecret,'hex'):randomBytes(32);
 const options={httpOnly:true,secure:secureCookie,sameSite:'strict',path:'/'};
 const sign=async(session,user)=>new SignJWT({sid:session.hash,kind:'web_access'}).setProtectedHeader({alg:'HS256',typ:'JWT'}).setIssuer(ISSUER).setAudience(AUDIENCE).setSubject(user.id).setIssuedAt().setExpirationTime(Math.min(Math.floor(Date.now()/1000)+ACCESS_SECONDS,Math.floor(session.expires/1000))).sign(key);
 const claims=async token=>{if(!token||token.length>4096)return null;try{const {payload,protectedHeader}=await jwtVerify(token,key,{issuer:ISSUER,audience:AUDIENCE,algorithms:['HS256'],requiredClaims:['sub','iat','exp','sid','kind'],maxTokenAge:ACCESS_SECONDS});return protectedHeader.typ==='JWT'&&payload.kind==='web_access'&&typeof payload.sid==='string'&&/^[a-f0-9]{64}$/.test(payload.sid)?payload:null}catch{return null}};
 const sessionFor=hash=>store.get('SELECT hash,user_id,expires FROM sessions WHERE hash=? AND expires>?',hash,Date.now());
 const userFor=hash=>store.authSessionHash(hash);
 async function issue(res,user,token){const session=sessionFor(hashToken(token));if(!session||session.user_id!==user.id)fail(401,'Session expired');res.cookie('fixl_session',await sign(session,user),{...options,maxAge:Math.min(ACCESS_SECONDS*1000,session.expires-Date.now())});res.cookie('fixl_refresh',token,{...options,maxAge:session.expires-Date.now()});return user}
 async function authenticate(req){const p=await claims(readCookie(req,'fixl_session'));if(!p)return null;const u=userFor(p.sid);return u?.id===p.sub?u:null}
 async function refresh(req,res){const token=readCookie(req,'fixl_refresh');const user=token&&/^[a-f0-9]{64}$/.test(token)?store.authSession(token):null;if(!user){clear(res);fail(401,'Session expired. Sign in again.')}return issue(res,user,token)}
 function clear(res){res.clearCookie('fixl_session',options);res.clearCookie('fixl_refresh',options)}
 async function logout(req,res){const token=readCookie(req,'fixl_refresh'),p=await claims(readCookie(req,'fixl_session'));if(token&&/^[a-f0-9]{64}$/.test(token))store.logout(token);if(p)store.run('DELETE FROM sessions WHERE hash=? AND user_id=?',p.sid,p.sub);clear(res)}
 return {issue,authenticate,refresh,clear,logout}
}

// Google OIDC authentication is separate from Claude's MCP OAuth authorization server.
export function configureGoogle(app,store,web,{clientId,clientSecret,redirectUri,allowedDomain,fetcher=fetch,secureCookie=false,allowSelfRegistration=false}={}){
 if(!clientId&&!clientSecret&&!redirectUri)return false;
 if(!clientId||!clientSecret||!redirectUri)throw Error('Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URI together');
 const callback=new URL(redirectUri);
 if(callback.pathname!=='/api/auth/google/callback'||callback.search||callback.hash||callback.username||callback.password||!(callback.protocol==='https:'||(callback.protocol==='http:'&&['127.0.0.1','localhost'].includes(callback.hostname))))throw Error('GOOGLE_REDIRECT_URI must be the exact HTTPS callback or an HTTP loopback callback');
 if(callback.protocol==='https:'&&!secureCookie)throw Error('HTTPS Google login requires SECURE_COOKIE=true');
 if(callback.protocol==='http:'&&secureCookie)throw Error('Local HTTP Google login requires SECURE_COOKIE=false');
 const redirectOrigin=callback.origin;
 const domain=allowedDomain?.trim().toLowerCase();
 if(domain&&!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(domain))throw Error('Invalid GOOGLE_ALLOWED_DOMAIN');
 const jwks=createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'),{timeoutDuration:10000,[customFetch]:(url,init)=>fetcher(url,{...init,redirect:'error'})});
 const stateCookie={httpOnly:true,secure:secureCookie,sameSite:'lax',path:'/api/auth/google',maxAge:10*60000};
 const link=(res,error)=>res.redirect(303,redirectOrigin+'/?google_error='+encodeURIComponent(error));
 store.db.exec('CREATE TABLE IF NOT EXISTS google_login_pending(state_hash TEXT PRIMARY KEY,nonce TEXT NOT NULL,verifier TEXT NOT NULL,expires INTEGER NOT NULL)');
 const rate=new Map();
 app.get('/api/auth/google/start',(req,res)=>{
  const key=req.ip,now=Date.now();for(const [k,v] of rate)if(v.until<=now)rate.delete(k);const slot=rate.get(key)||{n:0,until:now+60000};if(++slot.n>15)return link(res,'Too many sign-in attempts. Please try again later.');rate.set(key,slot);
  const state=secret(),nonce=secret(),verifier=randomBytes(48).toString('base64url');
  store.tx(()=>{store.run('DELETE FROM google_login_pending WHERE expires<=?',now);store.run('INSERT INTO google_login_pending VALUES(?,?,?,?)',hashToken(state),nonce,verifier,now+600000)});
  const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search=new URLSearchParams({client_id:clientId,redirect_uri:callback.href,response_type:'code',scope:'openid email profile',state,nonce,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',prompt:'select_account',...(domain?{hd:domain}:{})}).toString();
  res.cookie('fixl_google_state',state,stateCookie).redirect(302,url.href);
 });
 app.get('/api/auth/google/callback',async(req,res)=>{
  const state=req.query.state,stored=readCookie(req,'fixl_google_state');
  res.clearCookie('fixl_google_state',{httpOnly:true,secure:secureCookie,sameSite:'lax',path:'/api/auth/google'});
  if(typeof state!=='string'||!stored||!/^[a-f0-9]{64}$/.test(state)||state!==stored)return link(res,'Sign-in request expired. Start again.');
  const pending=store.tx(()=>{const row=store.get('SELECT * FROM google_login_pending WHERE state_hash=? AND expires>?',hashToken(state),Date.now());if(row)store.run('DELETE FROM google_login_pending WHERE state_hash=?',row.state_hash);return row});
  if(!pending)return link(res,'Sign-in request expired. Start again.');
  if(req.query.error||typeof req.query.code!=='string'||req.query.code.length>4096)return link(res,'Google sign-in was cancelled or could not complete.');
  try{
   const response=await fetcher('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({code:req.query.code,client_id:clientId,client_secret:clientSecret,redirect_uri:callback.href,grant_type:'authorization_code',code_verifier:pending.verifier}),redirect:'error',signal:AbortSignal.timeout(15000)});
   if(!response.ok)throw Error('Token exchange failed');
   const tokens=await response.json();if(typeof tokens.id_token!=='string'||tokens.id_token.length>16000)throw Error('No ID token');
   const {payload:p}=await jwtVerify(tokens.id_token,jwks,{issuer:['https://accounts.google.com','accounts.google.com'],audience:clientId,algorithms:['RS256'],requiredClaims:['sub','iat','exp','email','email_verified','nonce'],maxTokenAge:600,clockTolerance:10});
   const email=typeof p.email==='string'?p.email.trim().toLowerCase():'';
   // Google is authoritative for Gmail and managed Workspace addresses; do not auto-link arbitrary third-party email.
   const workspace=typeof p.hd==='string'&&p.hd.length>0&&email.endsWith('@'+p.hd.toLowerCase());
   if(p.nonce!==pending.nonce||p.email_verified!==true||!email||typeof p.sub!=='string'||!p.sub||p.sub.length>255||(p.azp&&p.azp!==clientId)||(Array.isArray(p.aud)&&p.aud.length>1&&p.azp!==clientId)||(!email.endsWith('@gmail.com')&&!workspace)||(domain&&(!workspace||p.hd.toLowerCase()!==domain)))return link(res,'Use a verified, authorized Google or Google Workspace account.');
   let user=store.googleLogin(email,p.sub);
   if(!user&&allowSelfRegistration){try{store.addUser({name:(typeof p.name==='string'&&p.name.trim())?p.name.trim().slice(0,100):email.split('@')[0],email,role:'employee',password:secret()})}catch{}user=store.googleLogin(email,p.sub)}
   if(!user)return link(res,'No Fixl account for this Google email. Create an account first (or ask your manager), then sign in with Google.');
   // Do not retain Google's ID, access or refresh tokens.
   await web.logout(req,res);const session=store.createSession(user.id);await web.issue(res,session.user,session.token);res.redirect(303,redirectOrigin+'/');
  }catch{return link(res,'Google sign-in could not be verified. Please try again.')}
 });
 return {startUrl:redirectOrigin+'/api/auth/google/start'}
}
