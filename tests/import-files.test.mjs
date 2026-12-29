// Multi-file / folder import: each file is parsed like a single-file upload, then created as its own draft.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../server/store.mjs';
import {createApp} from '../server/index.mjs';
import {readEntries,importBatch,pending,trackerRows,isIgnored,MAX_FILES,toBase64} from '../src/importFiles.js';

// Minimal stand-in for a browser File picked from a folder (webkitRelativePath) or loose (name only).
const bytesOf=data=>{const b=Buffer.from(data);return b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)};
const file=(path,data,{size,folder=true}={})=>({name:path.split('/').pop(),webkitRelativePath:folder?path:'',size:size??Buffer.byteLength(data),arrayBuffer:async()=>bytesOf(data)});
const tracker=rows=>JSON.stringify(rows);
const row=(id,over={})=>({id,feature:'Feature '+id,owner:'Harish',status:'In progress',progress:40,evidence:'',...over});
const byPath=(r,p)=>r.entries.find(e=>e.path===p);

test('each file is parsed by what it is: tracker JSON, HTML, or text',async()=>{
 const r=await readEntries([
  file('proj/plan.json',tracker([row('a'),row('b')])),
  file('proj/wrapped.json',JSON.stringify({rows:[row('c')]})),
  file('proj/config.json',JSON.stringify({debug:true})),
  file('proj/empty-list.json','[]'),
  file('proj/page.html','<h1>Hi</h1>'),
  file('proj/old.HTM','<p>x</p>'),
  file('proj/notes.md','# Notes'),
  file('proj/data.csv','a,b\n1,2'),
  file('proj/broken.json','{not json'),
 ]);
 assert.equal(byPath(r,'proj/plan.json').type,'tracker');
 assert.equal(byPath(r,'proj/plan.json').content.rows.length,2);
 assert.equal(byPath(r,'proj/wrapped.json').type,'tracker','{rows:[...]} is accepted like the single-file importer');
 assert.equal(byPath(r,'proj/config.json').type,'text','JSON that is not a tracker stays text');
 assert.equal(byPath(r,'proj/empty-list.json').type,'text');
 assert.equal(byPath(r,'proj/page.html').type,'html');
 assert.equal(byPath(r,'proj/old.HTM').type,'html');
 assert.deepEqual(byPath(r,'proj/notes.md').content,{type:'text',source:'# Notes'});
 assert.equal(byPath(r,'proj/data.csv').type,'text');
 assert.equal(byPath(r,'proj/broken.json').type,'text','invalid JSON is kept as text, never lost');
 assert.ok(r.entries.every(e=>e.include),'everything importable is ticked by default');
});

test('tracker detection matches the single-file importer',()=>{
 assert.ok(trackerRows([row('a')]));assert.ok(trackerRows({rows:[row('a')]}));
 assert.equal(trackerRows([]),null);assert.equal(trackerRows({}),null);assert.equal(trackerRows(null),null);
 assert.equal(trackerRows([row('a',{progress:'40'})]),null,'progress must be a number');
 assert.equal(trackerRows([row('a'),{id:'b'}]),null,'every row must be complete');
});

test('hidden and system files are never read; empty and oversized files are skipped with a reason',async()=>{
 let touched=false;
 const secret={...file('proj/.env','TOKEN=abc'),arrayBuffer:async()=>{touched=true;return bytesOf('TOKEN=abc')}};
 const r=await readEntries([
  secret,file('proj/.git/config','x'),file('proj/node_modules/pkg/index.js','x'),file('proj/.DS_Store','x'),file('proj/Thumbs.db','x'),
  file('proj/big.txt','x',{size:2_000_001}),file('proj/blank.txt','  \n '),file('proj/zero.bin','',{size:0}),file('proj/ok.txt','fine'),
 ]);
 assert.equal(touched,false,'a hidden file such as .env must not even be read');
 assert.equal(r.ignored,5);
 assert.equal(byPath(r,'proj/big.txt').skip,'Larger than 2 MB');
 assert.equal(byPath(r,'proj/blank.txt').skip,'Empty file');
 assert.equal(byPath(r,'proj/zero.bin').skip,'Empty file');
 assert.ok(!byPath(r,'proj/ok.txt').skip);
 assert.equal(r.entries.length,4,'ignored files are not listed');
 assert.ok(isIgnored('a/.hidden/b.txt')&&isIgnored('node_modules/x.js')&&!isIgnored('a/b.txt'));
});

test('every file type is accepted: any readable text keeps its text, anything else is kept as an attachment',async()=>{
 const png=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0xff,0xfe,0x00,0x01]);
 const utf16=Buffer.from('\ufeffhello','utf16le');
 const r=await readEntries([
  file('f/script.py','print("hi")'),file('f/Makefile','all:\n\techo hi'),file('f/LICENSE','MIT'),file('f/query.sql','select 1'),file('f/data.weird','plain text, odd extension'),
  file('f/photo.png',png),file('f/report.pdf',Buffer.concat([Buffer.from('%PDF-1.7\n'),Buffer.from([0xe2,0xe3,0xcf,0xd3,0x00])])),file('f/utf16.txt',utf16),file('f/nul.txt','abc\u0000def'),
 ]);
 for(const p of ['f/script.py','f/Makefile','f/LICENSE','f/query.sql','f/data.weird'])assert.equal(byPath(r,p).type,'text',p+' is readable text whatever its extension');
 for(const p of ['f/photo.png','f/report.pdf','f/utf16.txt','f/nul.txt']){
  const e=byPath(r,p);
  assert.equal(e.type,'file',p+' is kept as an attachment');
  assert.equal(e.content.type,'text');assert.match(e.content.source,/original is attached/);
  assert.equal(e.attachment.filename,p.split('/').pop());assert.ok(e.include&&!e.skip,'ticked by default, never refused for its type');
 }
 assert.equal((await toBase64(byPath(r,'f/photo.png').attachment.file)),png.toString('base64'),'bytes survive base64 exactly');
});

test('one import is capped by total size as well as file count',async()=>{
 const r=await readEntries(Array.from({length:30},(_,i)=>file('big/f'+String(i).padStart(2,'0')+'.txt','x',{size:2_000_000})));
 const ready=r.entries.filter(e=>!e.skip);
 assert.equal(ready.length,25,'25 x 2 MB = 50 MB');
 assert.ok(r.entries.filter(e=>e.skip).every(e=>/50 MB total/.test(e.skip)));
});

test('titles come from the path without the extension, stay unique, and fit the server limit',async()=>{
 const r=await readEntries([
  file('docs/a/readme.md','1'),file('docs/b/readme.md','2'),file('docs/same.md','3'),file('docs/same.txt','4'),
  file('x/'+'long-folder-name/'.repeat(20)+'file.md','5'),
  file('loose.md','6',{folder:false}),
 ]);
 const titles=r.entries.map(e=>e.title);
 assert.equal(new Set(titles).size,titles.length,'no two drafts share a title');
 assert.equal(byPath(r,'docs/a/readme.md').title,'docs/a/readme');
 assert.equal(byPath(r,'loose.md').title,'loose');
 assert.equal(byPath(r,'docs/same.md').title,'docs/same.md','same name, different extension keeps the extension');
 assert.ok(titles.every(t=>t.length>=1&&t.length<=200),'every title fits the 200-character server limit');
});

test('a batch is capped, and the order is stable',async()=>{
 const many=Array.from({length:MAX_FILES+7},(_,i)=>file('d/f'+String(i).padStart(3,'0')+'.txt','t'+i));
 const r=await readEntries(many.reverse());
 const ready=r.entries.filter(e=>!e.skip);
 assert.equal(ready.length,MAX_FILES);
 assert.equal(r.entries.filter(e=>/limit/.test(e.skip||'')).length,7);
 assert.equal(r.entries[0].path,'d/f000.txt','sorted by path regardless of selection order');
});

test('creating drafts: every kind is accepted by the server; one bad file does not stop the others',async()=>{
 const store=new Store(':memory:'),server=createApp(store).listen(0,'127.0.0.1');
 await new Promise(r=>server.on('listening',r));const base='http://127.0.0.1:'+server.address().port;
 try{
  const login=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'harish@fixl.test',password:'FixlDemo!2026'})});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const create=async body=>{const r=await fetch(base+'/api/artifacts',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(body)});const j=await r.json();if(!r.ok)throw new Error(j.error);return j};
  const r=await readEntries([
   file('p/good.json',tracker([row('a')])),
   file('p/dup-ids.json',tracker([row('a'),row('a')])),   // valid shape, rejected by the server (duplicate row ids)
   file('p/page.html','<p>x</p>'),file('p/note.md','# hi'),
  ]);
  const attach=async()=>{throw new Error('not expected')};
  const seen=[];
  const out=await importBatch(r.entries,{projectId:'hephestia',create,attach,onProgress:(d,t)=>seen.push([d,t])});
  assert.deepEqual(seen.at(-1),[4,4]);
  assert.equal(out[byPath(r,'p/good.json').key].ok,true);
  assert.equal(out[byPath(r,'p/page.html').key].ok,true);
  assert.equal(out[byPath(r,'p/note.md').key].ok,true);
  const bad=out[byPath(r,'p/dup-ids.json').key];
  assert.equal(bad.ok,false);assert.match(bad.error,/unique ID/);

  const list=await (await fetch(base+'/api/artifacts?projectId=hephestia',{headers:{Cookie:cookie}})).json();
  for(const t of ['p/good','p/page','p/note'])assert.ok(list.some(a=>a.title===t),'draft created: '+t);
  assert.ok(!list.some(a=>a.title==='p/dup-ids'));
  assert.equal(list.find(a=>a.title==='p/good').type,'tracker');
  assert.equal(list.find(a=>a.title==='p/page').type,'html');

  // Retrying only touches what failed; nothing is created twice.
  assert.deepEqual(pending(r.entries,out).map(e=>e.path),['p/dup-ids.json']);
  const fixed=r.entries.map(e=>e.path==='p/dup-ids.json'?{...e,content:{type:'tracker',rows:[row('a'),row('b')]}}:e);
  const again=await importBatch(fixed,{projectId:'hephestia',create,attach,results:out});
  assert.equal(again[byPath(r,'p/dup-ids.json').key].ok,true);
  const after=await (await fetch(base+'/api/artifacts?projectId=hephestia',{headers:{Cookie:cookie}})).json();
  assert.equal(after.filter(a=>a.title==='p/good').length,1,'the retry did not duplicate earlier drafts');

  // Unticked files are left alone.
  const one=await readEntries([file('q/a.txt','a'),file('q/b.txt','b')]);
  one.entries[1].include=false;
  const skippedRun=await importBatch(one.entries,{projectId:'hephestia',create});
  assert.deepEqual(Object.keys(skippedRun),[one.entries[0].key]);
 }finally{await new Promise(r=>server.close(r));store.close()}
});

test('a project the user cannot create in rejects every file, without touching the others',async()=>{
 const store=new Store(':memory:'),server=createApp(store).listen(0,'127.0.0.1');
 await new Promise(r=>server.on('listening',r));const base='http://127.0.0.1:'+server.address().port;
 try{
  const login=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'harish@fixl.test',password:'FixlDemo!2026'})});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const create=async body=>{const r=await fetch(base+'/api/artifacts',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(body)});const j=await r.json();if(!r.ok)throw new Error(j.error);return j};
  const r=await readEntries([file('a.txt','a'),file('b.txt','b')]);
  const out=await importBatch(r.entries,{projectId:'neith',create});   // harish is not on NEITH
  assert.ok(Object.values(out).every(x=>x.ok===false&&/denied/i.test(x.error)));
 }finally{await new Promise(r=>server.close(r));store.close()}
});

test('a non-text file is stored byte-for-byte as an attachment on its own draft',async()=>{
 const store=new Store(':memory:'),server=createApp(store).listen(0,'127.0.0.1');
 await new Promise(r=>server.on('listening',r));const base='http://127.0.0.1:'+server.address().port;
 try{
  const login=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'harish@fixl.test',password:'FixlDemo!2026'})});
  const cookie=login.headers.get('set-cookie').split(';')[0],H={Cookie:cookie,'Content-Type':'application/json'};
  const call=async(method,path,body)=>{const r=await fetch(base+path,{method,headers:H,body:body&&JSON.stringify(body)});const j=await r.json();if(!r.ok)throw new Error(j.error);return j};
  const create=b=>call('POST','/api/artifacts',b),attach=(a,v,b)=>call('POST','/api/artifacts/'+a+'/versions/'+v+'/attachments',b);
  const pdf=Buffer.concat([Buffer.from('%PDF-1.7\n'),Buffer.from(Array.from({length:3000},(_,i)=>(i*37)%256))]);
  const r=await readEntries([file('in/Spec Sheet.pdf',pdf),file('in/notes.md','# n')]);
  const out=await importBatch(r.entries,{projectId:'hephestia',create,attach});
  const e=byPath(r,'in/Spec Sheet.pdf'),res=out[e.key];
  assert.equal(res.ok,true);assert.equal(res.warning,undefined);
  const detail=await call('GET','/api/artifacts/'+res.id),v=detail.versions[0];
  assert.equal(detail.artifact.title,'in/Spec Sheet');
  const listed=await call('GET','/api/artifacts/'+res.id+'/versions/'+v.id+'/attachments');
  assert.equal(listed.length,1);assert.equal(listed[0].filename,'Spec Sheet.pdf');assert.equal(listed[0].size,pdf.length);
  const dl=await fetch(base+'/api/artifacts/'+res.id+'/versions/'+v.id+'/attachments/'+listed[0].id,{headers:{Cookie:cookie}});
  assert.deepEqual(Buffer.from(await dl.arrayBuffer()),pdf,'the downloaded file is identical to the upload');
  assert.equal(out[byPath(r,'in/notes.md').key].ok,true);

  // If only the attachment step fails, the draft still exists and the result says so instead of claiming success.
  const warn=await importBatch(r.entries.filter(x=>x.type==='file').map(x=>({...x,key:x.key+'-w',title:'warned'})),{projectId:'hephestia',create,attach:async()=>{throw new Error('disk full')}});
  const w=Object.values(warn)[0];
  assert.equal(w.ok,true);assert.match(w.warning,/could not be attached: disk full/);
 }finally{await new Promise(r=>server.close(r));store.close()}
});
