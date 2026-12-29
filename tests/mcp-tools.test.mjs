// Editing artifacts from Claude (MCP): large documents, targeted patches, and the review loop.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {Store} from '../server/store.mjs';
import {createApp} from '../server/index.mjs';

let store,server,base,mgr,har,harishMcp,project;
const PASSWORD='FixlDemo!2026';
const clients=[];
before(async()=>{
 store=new Store(':memory:');
 server=createApp(store,{ai:{apiKey:'unused',perHour:0}}).listen(0,'127.0.0.1');
 await new Promise(r=>server.on('listening',r));base='http://127.0.0.1:'+server.address().port;
 mgr=await login('arjun@fixl.test');har=await login('harish@fixl.test');
 harishMcp=await connect(har);
 project=(await req('/projects',har)).data[0].id;
});
after(async()=>{for(const c of clients)await c.client.close().catch(()=>{});await new Promise(r=>server.close(r));store.close()});
async function login(email,password=PASSWORD){const r=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});assert.equal(r.status,200,email);return {cookie:r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ')}}
async function req(path,who,method='GET',body,token){const r=await fetch(base+'/api'+path,{method,headers:{...(who?{Cookie:who.cookie}:{}),...(token?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});let data=null;try{data=await r.json()}catch{}return {status:r.status,data}}
// An MCP client signed in with a personal token, exactly as Claude Code / Claude Desktop would be.
async function connect(who){
 const token=(await req('/tokens',who,'POST',{label:'mcp test'})).data.token;
 const client=new Client({name:'test',version:'1'});
 await client.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+token}}}));
 const c={client,token,raw:[]};clients.push(c);
 c.call=async(name,args={})=>{const r=await client.callTool({name,arguments:args});const text=r.content?.[0]?.text??'';c.raw.push(text);let data=text;try{data=JSON.parse(text)}catch{}return {error:!!r.isError,data,chars:text.length}};
 return c;
}
const para=(i,pad=1)=>`<p>Paragraph ${i}: ${'lorem ipsum dolor sit amet '.repeat(pad)}</p>`;
const bigHtml=n=>'<html><body>\n'+Array.from({length:n},(_,i)=>para(i,40)).join('\n')+'\n</body></html>';
// An approved, published document written by Harish, so it is a normal editable artifact for him.
async function publishedBy(c,title,content){
 const made=await c.call('create_artifact',{projectId:project,title,content});assert.equal(made.error,false,made.data);
 const id=made.data.artifact.id,v=made.data.version.id;
 assert.equal((await c.call('submit_for_review',{artifactId:id,versionId:v})).error,false);
 assert.equal((await req(`/artifacts/${id}/versions/${v}/review`,mgr,'POST',{action:'approve',note:'ok'})).status,200);
 return {id,v};
}

test('Claude gets the editing tools, and none of them can publish',async()=>{
 const names=(await harishMcp.client.listTools()).tools.map(t=>t.name);
 for(const n of ['read_content','search_content','patch_artifact','recall_submission','restore_version','name_version','list_comments','add_comment','create_draft','update_draft','submit_for_review'])assert.ok(names.includes(n),n);
 assert.ok(!names.some(n=>/publish|approve|delete|share/.test(n)),'no tool can publish, approve, delete or share');
});

test('writing does not echo the document back, so a big document does not flood the conversation',async()=>{
 const src=bigHtml(1000);assert.ok(src.length>1_000_000);
 const made=await harishMcp.call('create_artifact',{projectId:project,title:'Echo test',content:{type:'html',source:src}});
 assert.equal(made.error,false);
 assert.ok(made.chars<2000,'the reply is a few hundred characters, not '+made.chars.toLocaleString());
 assert.equal(made.data.version.content.chars,src.length,'it still reports how big the document is');
});

test('a large document is returned as a preview; small documents and trackers come back whole',async()=>{
 const big=await publishedBy(harishMcp,'Large',{type:'html',source:bigHtml(800)});
 const got=await harishMcp.call('get_artifact',{artifactId:big.id});
 assert.equal(got.data.published.content.truncated,true);
 assert.ok(got.chars<10000,'preview only: '+got.chars);
 assert.match(got.data.published.content.howToRead,/read_content/);
 const small=await publishedBy(harishMcp,'Small',{type:'html',source:'<p>tiny</p>'});
 assert.equal((await harishMcp.call('get_artifact',{artifactId:small.id})).data.published.content.source,'<p>tiny</p>');
 const rows=Array.from({length:60},(_,i)=>({id:'r'+i,feature:'Feature '+i,owner:'Owner',status:'In progress',progress:10,evidence:'e'.repeat(600)}));
 const trk=await publishedBy(harishMcp,'Tracker',{type:'tracker',rows});
 const t=await harishMcp.call('get_artifact',{artifactId:trk.id});
 assert.equal(t.data.published.content.rows.length,60,'trackers are never cut: editing one needs every row');
 assert.ok(JSON.stringify(rows).length>30000);
});

test('read_content pages through a document and reassembles it exactly',async()=>{
 const src=bigHtml(300);const doc=await publishedBy(harishMcp,'Paged',{type:'html',source:src});
 let offset=0,text='',pages=0,r;
 do{r=(await harishMcp.call('read_content',{artifactId:doc.id,offset,length:50000})).data;text+=r.text;offset=r.nextOffset;pages++}while(r.hasMore&&pages<100);
 assert.equal(text,src);assert.equal(r.totalChars,src.length);assert.ok(pages>1);
 assert.equal((await harishMcp.call('read_content',{artifactId:doc.id,offset:src.length+10})).data.returned,0);
});

test('search_content finds text with context and offsets, ignoring case',async()=>{
 const doc=await publishedBy(harishMcp,'Searchable',{type:'html',source:'<h1>Report</h1><p>The Deadline is 1 March.</p><p>deadline again, DEADLINE once more</p>'});
 const r=(await harishMcp.call('search_content',{artifactId:doc.id,query:'deadline',context:6})).data;
 assert.equal(r.totalMatches,3);
 assert.equal(r.matches[0].match,'Deadline');assert.equal(r.matches[0].before,'p>The ');assert.equal(r.matches[0].after,' is 1 ');
 assert.equal((await harishMcp.call('search_content',{artifactId:doc.id,query:'nothing here'})).data.totalMatches,0);
 assert.equal((await harishMcp.call('search_content',{artifactId:doc.id,query:'deadline',maxMatches:1})).data.shown,1);
});

test('patch_artifact changes one place in a large document without resending it',async()=>{
 const src=bigHtml(900);const doc=await publishedBy(harishMcp,'Patch me',{type:'html',source:src});
 const patched=await harishMcp.call('patch_artifact',{artifactId:doc.id,replacements:[{find:'<p>Paragraph 7: ',replace:'<p>Paragraph SEVEN: '}],summary:'rename 7'});
 assert.equal(patched.error,false,patched.data);
 assert.ok(patched.chars<3000,'small reply: '+patched.chars);
 assert.equal(patched.data.replacements[0].replaced,1);assert.equal(patched.data.mode,'create');
 const draftId=patched.data.draft.id;
 // A second patch lands in the SAME draft, so edits accumulate instead of overwriting each other.
 const again=await harishMcp.call('patch_artifact',{artifactId:doc.id,replacements:[{find:'<p>Paragraph 9: ',replace:'<p>Paragraph NINE: '}]});
 assert.equal(again.data.mode,'update');assert.equal(again.data.draft.id,draftId);
 const full=(await req(`/artifacts/${doc.id}/versions/${draftId}`,har)).data.content.source;
 assert.equal(full,src.replace('<p>Paragraph 7: ','<p>Paragraph SEVEN: ').replace('<p>Paragraph 9: ','<p>Paragraph NINE: '),'only the two requested places changed');
 // The published version is untouched until a manager approves.
 assert.equal((await req('/artifacts/'+doc.id,har)).data.published.content.source,src);
 const miss=await harishMcp.call('patch_artifact',{artifactId:doc.id,replacements:[{find:'text that is not there',replace:'x'}]});
 assert.equal(miss.error,true);assert.match(miss.data,/None of the find strings/);
});

test('trackers are refused by patch_artifact with a pointer to the right tool',async()=>{
 const trk=await publishedBy(harishMcp,'Tracker patch',{type:'tracker',rows:[{id:'a',feature:'F',owner:'O',status:'In progress',progress:5,evidence:''}]});
 const r=await harishMcp.call('patch_artifact',{artifactId:trk.id,replacements:[{find:'F',replace:'G'}]});
 assert.equal(r.error,true);assert.match(r.data,/create_draft/);
});

test('the review loop: submit locks the draft, recall reopens it, feedback is readable',async()=>{
 const doc=await publishedBy(harishMcp,'Review loop',{type:'html',source:'<p>one</p><p>two</p>'});
 const p=await harishMcp.call('patch_artifact',{artifactId:doc.id,replacements:[{find:'one',replace:'1'}]});
 const vid=p.data.draft.id;
 assert.equal((await harishMcp.call('submit_for_review',{artifactId:doc.id,versionId:vid})).error,false);
 const locked=await harishMcp.call('patch_artifact',{artifactId:doc.id,replacements:[{find:'two',replace:'2'}]});
 assert.equal(locked.error,true);assert.match(locked.data,/recall_submission/);
 assert.equal((await harishMcp.call('recall_submission',{artifactId:doc.id,versionId:vid})).data.state,'draft');
 assert.equal((await harishMcp.call('patch_artifact',{artifactId:doc.id,replacements:[{find:'two',replace:'2'}]})).error,false);
 await harishMcp.call('submit_for_review',{artifactId:doc.id,versionId:vid});
 assert.equal((await req(`/artifacts/${doc.id}/versions/${vid}/review`,mgr,'POST',{action:'changes',note:'Please also fix the title'})).status,200);
 const v=(await harishMcp.call('get_version',{artifactId:doc.id,versionId:vid})).data;
 assert.equal(v.state,'changes_requested');assert.equal(v.review_note,'Please also fix the title');
 // Claude can revise in place after feedback and send it back.
 assert.equal((await harishMcp.call('patch_artifact',{artifactId:doc.id,replacements:[{find:'<p>1</p>',replace:'<h1>Title</h1><p>1</p>'}]})).data.mode,'update');
 assert.equal((await harishMcp.call('submit_for_review',{artifactId:doc.id,versionId:vid})).data.state,'review');
});

test('comments, naming and restoring work through Claude',async()=>{
 const doc=await publishedBy(harishMcp,'Workflow extras',{type:'html',source:'<p>v1</p>'});
 await req(`/artifacts/${doc.id}/versions/${doc.v}/comments`,mgr,'POST',{body:'Looks good'});
 const list=(await harishMcp.call('list_comments',{artifactId:doc.id,versionId:doc.v})).data;
 assert.ok(list.some(c=>c.body==='Looks good'));
 assert.equal((await harishMcp.call('add_comment',{artifactId:doc.id,versionId:doc.v,body:'Thanks'})).error,false);
 assert.equal((await harishMcp.call('name_version',{artifactId:doc.id,versionId:doc.v,label:'First approved'})).error,false);
 assert.equal((await req('/artifacts/'+doc.id,har)).data.versions.find(v=>v.id===doc.v).label,'First approved');
 // Restore needs an older published version to restore from.
 const p=await harishMcp.call('patch_artifact',{artifactId:doc.id,replacements:[{find:'v1',replace:'v2'}]});
 await harishMcp.call('submit_for_review',{artifactId:doc.id,versionId:p.data.draft.id});
 await req(`/artifacts/${doc.id}/versions/${p.data.draft.id}/review`,mgr,'POST',{action:'approve',note:''});
 const restored=await harishMcp.call('restore_version',{artifactId:doc.id,versionId:doc.v});
 assert.equal(restored.error,false,restored.data);assert.equal(restored.data.state,'draft');
 const body=(await req(`/artifacts/${doc.id}/versions/${restored.data.id}`,har)).data.content.source;
 assert.equal(body,'<p>v1</p>');
});

test('a token still cannot publish, approve, delete, share or manage tokens',async()=>{
 const doc=await publishedBy(harishMcp,'Locked down',{type:'html',source:'<p>x</p>'});
 const p=await harishMcp.call('patch_artifact',{artifactId:doc.id,replacements:[{find:'x',replace:'y'}]});
 const vid=p.data.draft.id,t=harishMcp.token;
 for(const [label,path,method,body] of [
  ['publish',`/artifacts/${doc.id}/versions/${vid}/publish`,'POST',{}],
  ['review',`/artifacts/${doc.id}/versions/${vid}/review`,'POST',{action:'approve'}],
  ['delete document',`/artifacts/${doc.id}`,'DELETE'],
  ['delete version',`/artifacts/${doc.id}/versions/${vid}`,'DELETE'],
  ['share by email',`/artifacts/${doc.id}/access`,'PUT',{email:'arjun@fixl.test',level:'view'}],
  ['public link',`/artifacts/${doc.id}/shares`,'POST',{}],
  ['list tokens','/tokens','GET'],
 ])assert.equal((await req(path,null,method,body,t)).status,403,label);
});

test('a person the document was shared with at Edit level can patch it through Claude, but a viewer cannot',async()=>{
 const mk=async(n,level)=>{const u=(await req('/users',mgr,'POST',{name:n,email:n+'@example.com',password:'a-long-password-1',role:'employee'})).data;return u};
 await mk('shared-editor');await mk('shared-viewer');
 const doc=await publishedBy(harishMcp,'Shared to Claude users',{type:'html',source:'<p>hello</p>'});
 // The creator can share view/edit; Harish is a member of the project and created it.
 assert.equal((await req(`/artifacts/${doc.id}/access`,har,'PUT',{email:'shared-editor@example.com',level:'edit'})).status,200);
 assert.equal((await req(`/artifacts/${doc.id}/access`,har,'PUT',{email:'shared-viewer@example.com',level:'view'})).status,200);
 const ed=await connect(await login('shared-editor@example.com','a-long-password-1'));
 const vw=await connect(await login('shared-viewer@example.com','a-long-password-1'));
 assert.equal((await ed.call('patch_artifact',{artifactId:doc.id,replacements:[{find:'hello',replace:'hi'}]})).error,false,'edit access');
 const denied=await vw.call('patch_artifact',{artifactId:doc.id,replacements:[{find:'hello',replace:'hi'}]});
 assert.equal(denied.error,true,'view access cannot edit');
 assert.equal((await vw.call('read_content',{artifactId:doc.id})).data.text,'<p>hello</p>','but can read');
});
