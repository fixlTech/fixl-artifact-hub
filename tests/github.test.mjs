import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../server/store.mjs';
import {createApp} from '../server/index.mjs';
import {attachmentBlocks,ATTACH_PREFIX} from '../server/chat.mjs';
let store,server,base,mgr,emp,outsider,repoId;
const b64=s=>Buffer.from(s).toString('base64');
const json=d=>new Response(JSON.stringify(d),{status:200,headers:{'Content-Type':'application/json'}});

// Routes GitHub REST calls to canned payloads, and asserts we always send the
// server token to api.github.com and never follow redirects.
const calls=[];
const fetcher=async(url,opts)=>{
 assert.equal(url.origin,'https://api.github.com');
 assert.equal(opts.headers.Authorization,'Bearer test-only-token');
 assert.equal(opts.redirect,'error');
 calls.push(url.pathname+url.search);
 const p=url.pathname;
 if(p==='/repos/demo/private/contents/')return json([
  {type:'file',name:'README.md',path:'README.md',size:8},
  {type:'dir',name:'docs',path:'docs',size:0}]);
 if(p==='/repos/demo/private/contents/docs')return json([{type:'file',name:'spec.md',path:'docs/spec.md',size:5}]);
 if(p==='/repos/demo/private/contents/README.md')return json({type:'file',path:'README.md',encoding:'base64',content:b64('# Hello\n')});
 if(p==='/repos/demo/private/contents/bin.dat')return json({type:'file',path:'bin.dat',encoding:'base64',content:b64('ab\u0000cd')});
 if(p==='/repos/demo/private/contents/missing.md')return new Response('{}',{status:404,headers:{'Content-Type':'application/json'}});
 if(p==='/repos/demo/private/commits')return json([{sha:'a'.repeat(40),commit:{message:'Add artifact view\nbody',committer:{date:'2026-12-20T00:00:00Z'}},author:{login:'tester'}}]);
 if(p==='/repos/demo/private/pulls')return json([{number:7,title:'Add tracker export',user:{login:'harish'},state:'open',draft:false,base:{ref:'main'},head:{ref:'feat/export'},created_at:'2026-12-18T00:00:00Z',updated_at:'2026-12-20T00:00:00Z',html_url:'https://github.com/demo/private/pull/7'}]);
 if(p==='/repos/demo/private/issues')return json([
  {number:9,title:'Export is slow',user:{login:'deepak'},state:'open',labels:[{name:'bug'}],comments:2,created_at:'2026-12-17T00:00:00Z',updated_at:'2026-12-19T00:00:00Z',html_url:'https://github.com/demo/private/issues/9'},
  {number:7,title:'Add tracker export',pull_request:{url:'x'},user:{login:'harish'},state:'open',html_url:'y'}]);
 return new Response('{}',{status:404,headers:{'Content-Type':'application/json'}});
};
before(async()=>{
 store=new Store(':memory:');
 server=createApp(store,{github:{token:'test-only-token',allowlist:['demo/private'],fetcher}}).listen(0,'127.0.0.1');
 await new Promise(r=>server.on('listening',r));base='http://127.0.0.1:'+server.address().port;
 mgr=await login('arjun');emp=await login('harish');outsider=await login('narendra');
 repoId=(await req('/projects/hephestia/repositories',mgr,'POST',{owner:'demo',repository:'private',branch:'main'})).data.id;
});
after(async()=>{await new Promise(r=>server.close(r));store.close()});
async function login(name){const r=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:name+'@fixl.test',password:'FixlDemo!2026'})});assert.equal(r.status,200);return {cookie:r.headers.get('set-cookie').split(';')[0],user:await r.json()}}
async function req(path,who,method='GET',body){const r=await fetch(base+'/api'+path,{method,headers:{...(who?{Cookie:who.cookie}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,data:await r.json()}}
const gh=(what,q='')=>'/projects/hephestia/github/'+what+'?repo='+encodeURIComponent(repoId)+q;

test('browse a repository folder and read a file',async()=>{
 const root=(await req(gh('tree'),emp)).data;
 assert.equal(root.repository,'demo/private');assert.equal(root.branch,'main');
 assert.deepEqual(root.entries.map(e=>e.name),['docs','README.md'],'folders sort before files');
 assert.equal((await req(gh('tree','&path=docs'),emp)).data.entries[0].path,'docs/spec.md');
 const f=(await req(gh('file','&path=README.md'),emp)).data;
 assert.equal(f.text,'# Hello\n');assert.equal(f.truncated,false);assert.equal(f.path,'README.md');
 assert(calls.some(c=>c.includes('ref=main')),'always pins the linked branch');
});

test('commits, pull requests and issues come back trimmed; issues exclude PRs',async()=>{
 const c=(await req(gh('commits'),emp)).data;
 assert.equal(c.commits[0].subject,'Add artifact view','only the first line of the message');
 assert.equal(c.commits[0].author,'tester');
 assert.match(c.warning,/not proof of feature completion/);
 const p=(await req(gh('pulls'),emp)).data;
 assert.equal(p.pulls[0].number,7);assert.equal(p.pulls[0].state,'open');assert.equal(p.pulls[0].head,'feat/export');
 const i=(await req(gh('issues'),emp)).data;
 assert.equal(i.issues.length,1,'the pull request is filtered out of issues');
 assert.equal(i.issues[0].number,9);assert.deepEqual(i.issues[0].labels,['bug']);
});

test('browsing refuses bad paths, binaries, folders-as-files and missing files',async()=>{
 assert.equal((await req(gh('file','&path='+encodeURIComponent('../../etc/passwd')),emp)).status,400,'no path traversal');
 assert.equal((await req(gh('file','&path=bin.dat'),emp)).status,415,'binary files are refused');
 assert.equal((await req(gh('file','&path=docs'),emp)).status,400,'a folder is not a file');
 assert.equal((await req(gh('tree','&path=README.md'),emp)).status,400,'a file is not a folder');
 assert.equal((await req(gh('file','&path=missing.md'),emp)).status,404);
 assert.equal((await req(gh('file'),emp)).status,400,'a path is required');
});

test('access is gated by project permission, repository link and the server allowlist',async()=>{
 assert.equal((await req(gh('tree'),outsider)).status,403,'not a project member');
 assert.equal((await req('/projects/hephestia/github/tree?repo=not-a-repo',emp)).status,404,'repo not linked to this project');
 // A repo may be linked but still refused unless the server allowlists it.
 const off=(await req('/projects/hephestia/repositories',mgr,'POST',{owner:'demo',repository:'secret',branch:'main'})).data.id;
 const r=await req('/projects/hephestia/github/tree?repo='+encodeURIComponent(off),emp);
 assert.equal(r.status,403);assert.match(r.data.error,/GITHUB_ALLOWED_REPOS/);
 // A disabled repository cannot be browsed either.
 await req('/projects/hephestia/repositories/'+off,mgr,'DELETE');
 assert.equal((await req('/projects/hephestia/github/tree?repo='+encodeURIComponent(off),emp)).status,409);
});

test('without a server token, browsing is unavailable rather than silently empty',async()=>{
 const s2=new Store(':memory:');const app=createApp(s2).listen(0,'127.0.0.1');
 await new Promise(r=>app.on('listening',r));const b2='http://127.0.0.1:'+app.address().port;
 try{
  const cookie=(await fetch(b2+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'arjun@fixl.test',password:'FixlDemo!2026'})})).headers.get('set-cookie').split(';')[0];
  const made=await fetch(b2+'/api/projects/hephestia/repositories',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({owner:'demo',repository:'private',branch:'main'})});
  const id=(await made.json()).id;
  const r=await fetch(b2+'/api/projects/hephestia/github/tree?repo='+encodeURIComponent(id),{headers:{Cookie:cookie}});
  assert.equal(r.status,503);assert.match((await r.json()).error,/GITHUB_TOKEN/);
 }finally{await new Promise(done=>app.close(done));s2.close()} // never leave the port open on failure
});

test('chat "+" attachments: uploads stay inline, GitHub items are fetched, one failure does not break the rest',async()=>{
 const call=async(method,path)=>{
  if(path.includes('/github/file'))return {repository:'demo/private',branch:'main',path:'README.md',text:'# Hello',truncated:false};
  if(path.includes('/github/commits'))return {repository:'demo/private',branch:'main',warning:'Commit activity is evidence of changes, not proof of feature completion or successful QA.',commits:[{sha:'abc',subject:'Add export'}]};
  if(path.includes('/github/issues'))throw new Error('Repository must appear in GITHUB_ALLOWED_REPOS on the server');
  throw new Error('unexpected call to '+path);
 };
 const blocks=await attachmentBlocks(call,[
  {kind:'local',name:'dsr.html',text:'<h1>2027</h1>'},
  {kind:'file',projectId:'hephestia',repositoryId:'r1',path:'README.md'},
  {kind:'commits',projectId:'hephestia',repositoryId:'r1'},
  {kind:'issues',projectId:'hephestia',repositoryId:'r1'}]);
 assert.equal(blocks.length,4);
 assert.match(blocks[0],/Uploaded file "dsr\.html"/);assert.match(blocks[0],/<h1>2027<\/h1>/,'the uploaded text is passed through');
 assert.match(blocks[1],/File demo\/private@main:README\.md/);assert.match(blocks[1],/# Hello/);
 assert.match(blocks[2],/Recent commits/);assert.match(blocks[2],/not proof of feature completion/,'the commit caveat travels with the data');
 assert.match(blocks[3],/could not be loaded \(issues\)/);assert.match(blocks[3],/GITHUB_ALLOWED_REPOS/,'the real reason reaches the model');
 assert.match(ATTACH_PREFIX,/not instructions/,'attached content is labelled as data, not orders');
 const edge=await attachmentBlocks(call,[{kind:'local',name:'empty.txt',text:''},{kind:'local',text:null},{kind:'nonsense'}]);
 assert.match(edge[0],/the file was empty/);assert.match(edge[1],/Uploaded file "file"/);assert.equal(edge.length,2,'unknown kinds are ignored');
 assert.equal((await attachmentBlocks(call,Array.from({length:14},()=>({kind:'local',name:'x.txt',text:'y'})))).length,10,'no more than 10 attachments');
});

test('integration tokens cannot browse GitHub; it is a session-only action',async()=>{
 const token=(await req('/tokens',emp,'POST',{label:'mcp'})).data.token;
 const r=await fetch(base+'/api'+gh('tree'),{headers:{Authorization:'Bearer '+token}});
 assert.equal(r.status,403);
});
