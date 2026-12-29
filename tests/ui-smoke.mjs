// Real-browser smoke test for the in-app AI screens: headless Chrome/Edge driven over the DevTools protocol
// against a throwaway Fixl server (in-memory database, port 5099) whose AI provider is a local stand-in.
// Nothing here touches real data or keys.   Run: npm run build && npm run test:ui
// Set CHROME_PATH if your browser is somewhere unusual; screenshots go to SMOKE_OUT (default: the temp folder).
import http from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {existsSync} from 'node:fs';
import {Store} from '../server/store.mjs';
import {createApp} from '../server/index.mjs';

const OUT=(process.env.SMOKE_OUT||tmpdir()).replace(/[\\/]?$/,'/');
const CHROME=[process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/google-chrome','/usr/bin/chromium','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p=>p&&existsSync(p));
if(!CHROME){console.error('No Chrome or Edge found. Set CHROME_PATH.');process.exit(2)}
const sse=(res,events)=>{res.writeHead(200,{'Content-Type':'text/event-stream'});for(const e of events)res.write(e);res.end()};
const an=(type,o)=>'event: '+type+'\ndata: '+JSON.stringify({type,...o})+'\n\n';
const seen=[];
// Stand-in for the Anthropic API.
const fake=http.createServer((req,res)=>{let b='';req.on('data',c=>b+=c);req.on('end',()=>{
 const body=JSON.parse(b);seen.push(body);
 const start=an('message_start',{message:{id:'m',type:'message',role:'assistant',model:body.model,content:[],stop_reason:null,usage:{input_tokens:200,output_tokens:1}}});
 const toolNames=(body.tools||[]).map(t=>t.name);
 const last=body.messages.at(-1);
 if(toolNames.includes('propose_edits')&&typeof last.content==='string'){
  return sse(res,[start,an('content_block_start',{index:0,content_block:{type:'tool_use',id:'tu1',name:'propose_edits',input:{}}}),
   an('content_block_delta',{index:0,delta:{type:'input_json_delta',partial_json:JSON.stringify({replacements:[{find:'Beta ships in Q3.',replace:'Beta ships in Q2.'}],explanation:'Moved the beta one quarter earlier.'})}}),
   an('content_block_stop',{index:0}),an('message_delta',{delta:{stop_reason:'tool_use',stop_sequence:null},usage:{output_tokens:60}}),an('message_stop',{})]);
 }
 sse(res,[start,an('content_block_start',{index:0,content_block:{type:'text',text:''}}),an('content_block_delta',{index:0,delta:{type:'text_delta',text:'Hello from the stand-in model.'}}),an('content_block_stop',{index:0}),an('message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:8}}),an('message_stop',{})]);
})}).listen(0,'127.0.0.1');
await new Promise(r=>fake.on('listening',r));

const store=new Store(':memory:');
const app=createApp(store,{allowedOrigins:['http://127.0.0.1:5099'],ai:{apiKey:'stand-in-key',anthropicBaseUrl:'http://127.0.0.1:'+fake.address().port,perHour:100}}).listen(5099,'127.0.0.1');
await new Promise(r=>app.on('listening',r));
const base='http://127.0.0.1:'+app.address().port;
const api=async(path,who,method='GET',body)=>{const r=await fetch(base+'/api'+path,{method,headers:{...(who?{Cookie:who}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});return r.json().catch(()=>({}))};
const mgrCookie=(await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'arjun@fixl.test',password:'FixlDemo!2026'})})).headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
const harCookie=(await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'harish@fixl.test',password:'FixlDemo!2026'})})).headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
const project=(await api('/projects',harCookie))[0].id;
const made=await api('/artifacts',mgrCookie,'POST',{projectId:project,title:'Roadmap',content:{type:'html',source:'<h1>Roadmap</h1><p>Beta ships in Q3.</p><p>GA ships in Q4.</p>'}});
await api(`/artifacts/${made.artifact.id}/versions/${made.version.id}/publish`,mgrCookie,'POST');

// ---- Chrome over CDP
const dir=mkdtempSync(join(tmpdir(),'fixl-chrome-'));
const chrome=spawn(CHROME,['--headless=new','--remote-debugging-port=9333','--user-data-dir='+dir,'--window-size=1440,1000','--no-first-run','--disable-gpu','about:blank'],{stdio:'ignore'});
let ws,id=0;const pending=new Map();
for(let i=0;i<50;i++){try{const t=await (await fetch('http://127.0.0.1:9333/json')).json();const page=t.find(x=>x.type==='page');if(page){ws=new WebSocket(page.webSocketDebuggerUrl);break}}catch{}await new Promise(r=>setTimeout(r,200))}
if(!ws)throw new Error('Chrome did not start');
await new Promise(r=>ws.addEventListener('open',r));
const events=[];
ws.addEventListener('message',m=>{const d=JSON.parse(m.data);if(d.id&&pending.has(d.id)){pending.get(d.id)(d);pending.delete(d.id)}else events.push(d)});
const send=(method,params={})=>new Promise(r=>{const i=++id;pending.set(i,r);ws.send(JSON.stringify({id:i,method,params}))});
const ev=async expr=>{const r=await send('Runtime.evaluate',{expression:expr,awaitPromise:true,returnByValue:true});if(r.result?.exceptionDetails)throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.description||r.result.exceptionDetails));return r.result?.result?.value};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const waitFor=async(expr,label,ms=15000)=>{const t=Date.now();while(Date.now()-t<ms){if(await ev(expr))return true;await sleep(200)}throw new Error('Timed out waiting for: '+label)};
const shot=async name=>{const r=await send('Page.captureScreenshot',{format:'png'});writeFileSync(OUT+name+'.png',Buffer.from(r.result.data,'base64'))};
const click=text=>ev(`(()=>{const all=[...document.querySelectorAll('button,a')];const b=all.find(x=>x.textContent.trim()===${JSON.stringify(text)})||all.find(x=>x.textContent.trim().includes(${JSON.stringify(text)}));if(!b)return false;b.click();return true})()`);
const type=(sel,val)=>ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return false;const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,${JSON.stringify(val)});el.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
const results=[];const ok=(name,pass,detail='')=>{results.push({name,pass,detail});console.log((pass?'PASS ':'FAIL ')+name+(detail?' - '+detail:''))};

try{
 await send('Page.enable');await send('Runtime.enable');await send('Log.enable');
 const consoleErrors=[];
 await send('Page.navigate',{url:base});
 await waitFor("!!document.querySelector('input[type=password]')",'login form');
 await type("input[type=email], input[placeholder*='mail']",'harish@fixl.test');await type('input[type=password]','FixlDemo!2026');
 await click('Continue');
 await waitFor("!!document.querySelector('.sidebar')",'workspace after login');
 ok('employee signs in and the workspace loads',true);
 const hasNav=await ev("[...document.querySelectorAll('.nav-item')].some(x=>x.textContent.includes('AI settings'))");
 ok('employees do not see the AI settings page',!hasNav);
 // open the document
 await ev(`location.hash='artifact/${made.artifact.id}'`);
 await waitFor("!!document.querySelector('#ai-refine')",'Refine with AI panel');
 await shot('01-refine-panel');
 ok('Refine with AI panel is on the document page',true);
 await type('#ai-refine textarea','Beta is now Q2');
 await click('Suggest changes');
 await waitFor("!!document.querySelector('.ai-result .ai-item')",'proposal');
 const proposal=await ev("document.querySelector('.ai-result').innerText");
 await shot('02-refine-proposal');
 ok('a before/after proposal is shown with the model name',/Suggested by Claude Sonnet/.test(proposal)&&/Q2/.test(proposal)&&/Q3/.test(proposal),proposal.replace(/\s+/g,' ').slice(0,160));
 const versionsBefore=(await api('/artifacts/'+made.artifact.id,mgrCookie)).versions.length;
 ok('nothing is saved until the person accepts',versionsBefore===1);
 await click('Save as draft');
 await waitFor("[...document.querySelectorAll('.toast')].some(t=>/Saved as a draft/.test(t.textContent))",'saved toast');
 const after=(await api('/artifacts/'+made.artifact.id,mgrCookie)).versions;
 const draft=after.find(v=>v.state==='draft');
 ok('accepting saves exactly one draft labelled with the model',after.length===2&&draft&&/Claude Sonnet/.test(draft.ai_model),JSON.stringify({n:after.length,model:draft?.ai_model}));
 await sleep(800);await shot('03-after-save');
 // version history shows the AI label
 await click('Versions');await sleep(600);await shot('04-history');
 const hist=await ev("document.querySelector('.history')?.innerText||''");
 ok('version history shows AI-assisted drafts',/AI-assisted/.test(hist),hist.replace(/\s+/g,' ').slice(0,200));
 // assistant chat opens about the document
 await ev("document.querySelector('.chat-fab')?.click()");
 await waitFor("!!document.querySelector('.chat-panel')",'chat panel');
 await click('Open the assistant');await sleep(400);
 const ctx=await ev("document.querySelector('.chat-context')?.innerText||''");
 ok('the assistant can be opened on the current document',/Roadmap/.test(ctx),ctx);
 await type('.chat-input input','hello');await click('Send');
 await waitFor("[...document.querySelectorAll('.chat-bubble')].some(b=>/stand-in model/.test(b.textContent))",'assistant reply');
 await shot('05-chat');
 ok('the assistant replies through the provider layer',true);
 const sentSystem=seen.at(-1).system;
 ok('the model was told which document is open',/Roadmap/.test(String(sentSystem)));
 // manager settings page
 await send('Page.navigate',{url:'about:blank'});
 await send('Page.navigate',{url:base});
 await waitFor("!!document.querySelector('.sidebar')",'reload (session cookie persists)',8000).catch(()=>null);
 await ev("fetch('/api/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(()=>1)");
 await send('Page.navigate',{url:base});
 await waitFor("!!document.querySelector('input[type=password]')",'login form again');
 await type("input[type=email], input[placeholder*='mail']",'arjun@fixl.test');await type('input[type=password]','FixlDemo!2026');await click('Continue');
 await waitFor("!!document.querySelector('.sidebar')",'manager workspace');
 await ev("location.hash='ai'");
 await waitFor("!!document.querySelector('.ai-settings')",'AI settings page');
 await sleep(500);await shot('06-ai-settings');
 const page=await ev("document.querySelector('.content').innerText");
 ok('manager sees AI settings with services, usage and projects',/Services and models/.test(page)&&/Usage this month/.test(page)&&/Projects/.test(page)&&/set by the server/.test(page));
 ok('the server key is never shown on the page',!/stand-in-key/.test(await ev('document.documentElement.outerHTML')));
 ok('usage shows the requests made during this run',/tokens used/.test(page)&&/Harish/.test(page),page.match(/[\d,]+ tokens used/)?.[0]);
 // turn AI off for the project from the page
 const pname=(await api('/projects',harCookie))[0].name;
 await ev(`[...document.querySelectorAll('.ai-settings table tr')].find(r=>r.innerText.includes(${JSON.stringify(pname)})).querySelector('input[type=checkbox]').click()`);
 await sleep(800);
 const pol=await api('/ai/status?artifactId='+made.artifact.id,mgrCookie);
 ok('switching a project off from the page takes effect',pol.artifact.enabled===false);
 await shot('07-project-off');
}catch(e){ok('smoke run completed',false,e.message);try{await shot('failure');console.log('URL',await ev('location.href'),'body',await ev('document.body.innerHTML.length'));console.log(events.filter(x=>/exception|Log|console/i.test(x.method)).slice(0,6).map(x=>JSON.stringify(x.params).slice(0,400)).join('\n'))}catch(x){console.log('debug failed',x.message)}}
finally{
 const failed=results.filter(r=>!r.pass).length;
 console.log(`\n${results.length-failed}/${results.length} checks passed`);
 try{await send('Browser.close')}catch{};chrome.kill();fake.close();app.close();store.close();
 process.exit(failed?1:0);
}
