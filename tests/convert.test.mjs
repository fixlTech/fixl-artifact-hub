// Document -> HTML preview conversion (src/convert.js) and how the importer uses it.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {createCanvas,loadImage} from '@napi-rs/canvas';
import {convertFile,HTML_BUDGET,parseDelimited} from '../src/convert.js';
import {readEntries,importBatch} from '../src/importFiles.js';
import {Store} from '../server/store.mjs';
import {createApp} from '../server/index.mjs';
import {env,makePdf,textPage,noisePage,makeDocx} from './convert-env.mjs';

const utf8=s=>new Uint8Array(Buffer.from(s));
const conv=(name,data,text)=>convertFile({name,bytes:data instanceof Uint8Array?data:utf8(data),text:text===undefined?(typeof data==='string'?data:null):text},env);
const page1Image=html=>Buffer.from(html.match(/src="data:image\/jpeg;base64,([^"]+)"/)[1],'base64');
const inkOf=async jpeg=>{const img=await loadImage(jpeg),c=createCanvas(img.width,img.height),x=c.getContext('2d');x.drawImage(img,0,0);const d=x.getImageData(0,0,img.width,img.height).data;let dark=0;for(let i=0;i<d.length;i+=4)if(d[i]<90&&d[i+1]<90&&d[i+2]<90)dark++;return dark};

test('every converted page uses relative units and fluid media, never a fixed pixel layout',async()=>{
 const {html}=await conv('a.md','# Title\n\ntext');
 assert.match(html,/<meta name="viewport"/);
 assert.match(html,/max-width:60em/);
 assert.match(html,/img,svg,video\{max-width:100%;height:auto\}/);
 assert.match(html,/font:1rem\/1\.6/);
 assert.doesNotMatch(html,/font-size:\d+px/,'no pixel font sizes');
 assert.doesNotMatch(html,/(?<![-\w])(?:max-)?width:\d{2,}px/,'no pixel widths (the 1px visually-hidden helper is the only exception)');
 assert.doesNotMatch(html,/<script/i,'converted pages contain no scripts');
});

test('Markdown keeps its structure; raw HTML and script links are neutralised',async()=>{
 const r=await conv('notes.md','# Heading\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n[ok](https://example.com) and [bad](javascript:alert(1))\n\n<script>alert(1)</script>\n\n`code`');
 assert.equal(r.from,'Markdown');
 assert.match(r.html,/<h1>Heading<\/h1>/);assert.match(r.html,/<li>one<\/li>/);assert.match(r.html,/<table>/);
 assert.match(r.html,/<a href="https:\/\/example\.com"/);
 assert.doesNotMatch(r.html,/javascript:/i,'script URLs are dropped');
 assert.doesNotMatch(r.html,/<script>alert/,'raw HTML is shown as text, not run');
 assert.match(r.html,/&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('CSV and TSV become tables; quotes, commas, line breaks and markup are handled',async()=>{
 const csv='name,note\n"Smith, J","said ""hi""\nthere"\n<b>x</b>,3\n';
 assert.deepEqual(parseDelimited(csv,','),[['name','note'],['Smith, J','said "hi"\nthere'],['<b>x</b>','3']]);
 const r=await conv('data.csv',csv);
 assert.equal(r.from,'CSV');
 assert.match(r.html,/<th>name<\/th><th>note<\/th>/);assert.match(r.html,/<td>Smith, J<\/td>/);assert.match(r.html,/&lt;b&gt;x&lt;\/b&gt;/);
 assert.doesNotMatch(r.html,/<b>x<\/b>/);
 assert.match((await conv('semi.csv','a;b\n1;2')).html,/<th>a<\/th><th>b<\/th>/,'semicolon-separated files are detected');
 const t=await conv('t.tsv','a\tb\n1\t2');assert.equal(t.from,'TSV');assert.match(t.html,/<td>2<\/td>/);
});

// The column count used to be Math.max(1,...rows.map(r=>r.length)) - one argument per
// row, so a long file blew the call stack and the import silently fell back to "no preview".
test('a CSV with far more rows than the stack can hold still converts',async()=>{
 const csv='a,b\n'+Array.from({length:200000},(_,i)=>i+',x').join('\n');
 const r=await conv('huge.csv',csv);
 assert.equal(r.from,'CSV');
 assert.match(r.html,/<th>a<\/th><th>b<\/th>/);
 assert.match(r.html,/Showing the first /,'it trims to the size budget instead of failing');
});

test('plain text and code are shown exactly as written, and overlong text is cut to fit',async()=>{
 const src='line one\n    indented <tag> & "quotes"\n\n\tTabbed\n';
 const r=await conv('notes.log',src);
 assert.equal(r.from,'Text');
 assert.ok(r.html.includes('<pre class="plain">'+src.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')+'</pre>'),'whitespace and symbols are preserved verbatim');
 const big=await conv('huge.txt','<'.repeat(1_900_000));   // every "<" grows to "&lt;"
 assert.ok(big.html.length<=HTML_BUDGET,'stays under the HTML size limit');
 assert.match(big.html,/only the beginning is shown/);
});

test('Word documents keep headings, emphasis and tables',async()=>{
 const r=await conv('report.docx',await makeDocx(),null);
 assert.equal(r.from,'Word');
 assert.match(r.html,/<h1>Quarterly report<\/h1>/);
 assert.match(r.html,/<strong>twelve percent<\/strong>/);
 assert.match(r.html,/<table>[\s\S]*<td><p>Region<\/p><\/td>[\s\S]*<td><p>42<\/p><\/td>/);
 await assert.rejects(conv('broken.docx',utf8('this is not a zip file'),null));
});

test('Excel, legacy .xls and OpenDocument sheets become tables, keeping merges, formats and hiding hidden sheets',async()=>{
 const wb=XLSX.utils.book_new();
 const ws=XLSX.utils.aoa_to_sheet([['Report','','Total'],['Growth',0.256,1234.5],['<b>raw</b>',null,'x']]);
 ws['!merges']=[{s:{r:0,c:0},e:{r:0,c:1}}];
 ws.B2.z='0.0%';ws.C2.z='#,##0.00';
 XLSX.utils.book_append_sheet(wb,ws,'Summary');
 XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([['secret']]),'Hidden');
 XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([['second sheet']]),'Other');
 wb.Workbook={Sheets:[{Hidden:0},{Hidden:1},{Hidden:0}]};
 for(const [type,name] of [['xlsx','book.xlsx'],['biff8','old.xls'],['ods','sheet.ods']]){
  const data=new Uint8Array(XLSX.write(wb,{type:'array',bookType:type,cellStyles:true}));
  const r=await conv(name,data,null);
  assert.equal(r.from,'Excel',name);
  assert.match(r.html,/<h2>Summary<\/h2>/,name);assert.match(r.html,/<h2>Other<\/h2>/,name);
  assert.match(r.html,/colspan="2"/,name+': merged cells');
  if(type==='ods')continue;    // SheetJS cannot write hidden-sheet flags or number formats into .ods, so there is nothing more to check
  assert.doesNotMatch(r.html,/secret|<h2>Hidden/,name+': hidden sheet stays hidden');
  assert.match(r.html,/25\.6%/,name+': number format is applied');assert.match(r.html,/1,234\.50/,name);
  assert.match(r.html,/&lt;b&gt;raw&lt;\/b&gt;/,name+': cell text is escaped');
 }
 // A sheet too big for one page is cut to its first rows, with a note.
 const rows=Array.from({length:80000},(_,i)=>['row '+i,i,'filler text to take up space']);
 const big=XLSX.utils.book_new();XLSX.utils.book_append_sheet(big,XLSX.utils.aoa_to_sheet(rows),'Big');
 const r=await conv('big.xlsx',new Uint8Array(XLSX.write(big,{type:'array',bookType:'xlsx'})),null);
 assert.ok(r.html.length<=HTML_BUDGET);assert.match(r.html,/first rows/);assert.match(r.html,/row 0</);
});

test('images are embedded as data URIs (SVG never inline); oversized photos are recompressed to fit',async()=>{
 const c=createCanvas(40,20),x=c.getContext('2d');x.fillStyle='#c00';x.fillRect(0,0,40,20);
 const png=new Uint8Array(c.toBuffer('image/png'));
 const small=await conv('logo.PNG',png,null);
 assert.equal(small.from,'Image');assert.match(small.html,/<img class="photo" src="data:image\/png;base64,/);
 const svg='<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script><rect width="10" height="10"/></svg>';
 const s=await conv('v.svg',svg);
 assert.match(s.html,/src="data:image\/svg\+xml;base64,/);assert.doesNotMatch(s.html,/<script/i,'an SVG is shown as an image, so its script cannot run');
 // Noise does not compress: a ~1.7 MB PNG would be ~2.3 MB as a data URI.
 const n=createCanvas(700,700),nx=n.getContext('2d'),img=nx.createImageData(700,700);
 for(let i=0;i<img.data.length;i+=4){img.data[i]=Math.random()*256;img.data[i+1]=Math.random()*256;img.data[i+2]=Math.random()*256;img.data[i+3]=255}
 nx.putImageData(img,0,0);
 const noisy=new Uint8Array(n.toBuffer('image/png'));assert.ok(noisy.length>1_500_000,'fixture is large: '+noisy.length);
 const big=await conv('photo.png',noisy,null);
 assert.ok(big.html.length<=HTML_BUDGET);assert.match(big.html,/data:image\/jpeg;base64,/);
});

test('PDF pages are drawn as images, so the look is unchanged, and their text stays searchable',async()=>{
 const pdf=makePdf([textPage('Hello PDF world'),'0 0 1 rg 20 20 100 60 re f']);
 const r=await conv('doc.pdf',pdf,null);
 assert.equal(r.from,'PDF');
 assert.equal((r.html.match(/<figure class="pg">/g)||[]).length,2,'one image per page');
 assert.match(r.html,/alt="Page 1 of 2"/);
 assert.match(r.html,/<figcaption class="vh">Hello PDF world<\/figcaption>/,'text kept for search and screen readers');
 assert.ok(await inkOf(page1Image(r.html))>5000,'the page really shows the rendered text');
 assert.doesNotMatch(r.html,/%PDF|<script/);
 await assert.rejects(conv('bad.pdf',utf8('%PDF-1.4 not really a pdf'),null));
});

test('a long, image-heavy PDF is shrunk to fit and, if it still cannot, cut with a note and the full file attached',async()=>{
 const pdf=makePdf(Array.from({length:40},(_,i)=>noisePage(i+1)));
 const r=await conv('scan.pdf',pdf,null);
 assert.ok(r.html.length<=HTML_BUDGET,'under the HTML size limit: '+r.html.length);
 const shown=(r.html.match(/<figure class="pg">/g)||[]).length;
 assert.ok(shown>=1&&shown<40,'kept a prefix of the pages: '+shown);
 assert.match(r.html,new RegExp('first '+shown+' of 40 pages'));assert.match(r.html,/full PDF is attached/);
});

test('files with no converter return null; the type is recognised by content as well as name',async()=>{
 assert.equal(await conv('deck.pptx',new Uint8Array([0x50,0x4b,3,4,0xff,0xfe,0,1]),null),null);
 assert.equal(await conv('archive.zip',new Uint8Array([0x50,0x4b,3,4,0xff,0,0,1]),null),null);
 const noExt=await conv('download',makePdf([textPage('No extension')]),null);
 assert.equal(noExt.from,'PDF','a PDF without a .pdf name is still recognised');
});

// ---------- how the importer uses it ----------
const asFile=(path,data)=>{const b=data instanceof Uint8Array?data:utf8(data);return {name:path.split('/').pop(),webkitRelativePath:path,size:b.length,arrayBuffer:async()=>b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)}};
const convertWithEnv=doc=>convertFile(doc,env);
const find=(r,p)=>r.entries.find(e=>e.path===p);

test('importer: documents become HTML previews with the original attached; HTML and trackers are left alone',async()=>{
 const tracker=JSON.stringify([{id:'a',feature:'F',owner:'o',status:'In progress',progress:10}]);
 const r=await readEntries([
  asFile('d/readme.md','# Hi'),asFile('d/data.csv','a,b\n1,2'),asFile('d/report.docx',await makeDocx()),asFile('d/spec.pdf',makePdf([textPage('Spec')])),
  asFile('d/page.html','<p>mine</p>'),asFile('d/plan.json',tracker),asFile('d/config.json','{"a":1}'),asFile('d/notes.txt','plain'),
 ],{convert:convertWithEnv});
 for(const [p,from] of [['d/readme.md','Markdown'],['d/data.csv','CSV'],['d/report.docx','Word'],['d/spec.pdf','PDF'],['d/config.json','Text'],['d/notes.txt','Text']]){
  const e=find(r,p);
  assert.equal(e.type,'html',p);assert.equal(e.from,from,p);assert.equal(e.content.type,'html',p);
  assert.equal(e.attachment.filename,p.split('/').pop(),p+': original kept');
  assert.ok(e.content.source.length<=HTML_BUDGET);
 }
 assert.deepEqual(find(r,'d/page.html').content,{type:'html',source:'<p>mine</p>'},'an HTML file is stored exactly as written');
 assert.equal(find(r,'d/page.html').attachment,undefined);
 assert.equal(find(r,'d/plan.json').type,'tracker');assert.equal(find(r,'d/plan.json').attachment,undefined);
});

test('importer: a file that cannot be converted still imports, with a notice',async()=>{
 const r=await readEntries([
  asFile('x/corrupt.docx',new Uint8Array([0x50,0x4b,3,4,0xff,0xfe,0,1,9,9])),asFile('x/ascii.docx',utf8('this is plain text, not a real docx')),asFile('x/slides.pptx',new Uint8Array([0x50,0x4b,3,4,0xff,0xfe,0,1])),asFile('x/blob.bin',new Uint8Array([0,1,2,0xff,0xfe])),
 ],{convert:convertWithEnv});
 const bad=find(r,'x/corrupt.docx'),deck=find(r,'x/slides.pptx');
 for(const e of [bad,deck,find(r,'x/blob.bin')]){assert.equal(e.type,'file');assert.ok(e.attachment,'original kept');assert.ok(!e.skip)}
 assert.match(bad.notice,/No preview could be made/);assert.match(deck.notice,/No preview for this file type/);
 // Readable text that fails to convert stays a text draft, and the original is kept too.
 const ascii=find(r,'x/ascii.docx');assert.equal(ascii.type,'text');assert.ok(ascii.attachment);assert.match(ascii.notice,/No preview could be made/);
 // Without a converter (for instance if it fails to load) everything still imports as before.
 const plain=await readEntries([asFile('y/a.md','# t'),asFile('y/b.pdf',new Uint8Array([...makePdf([textPage('x')]),0xe2,0xe3,0xcf,0xd3]))]);
 assert.equal(find(plain,'y/a.md').type,'text');assert.equal(find(plain,'y/b.pdf').type,'file');
});

test('importer progress is reported file by file',async()=>{
 const seen=[];
 await readEntries([asFile('p/a.md','a'),asFile('p/b.md','b')],{convert:convertWithEnv,onProgress:(d,t)=>seen.push([d,t])});
 assert.deepEqual(seen.at(-1),[2,2]);assert.ok(seen.length>=3);
});

test('end to end: a PDF and a spreadsheet are created as HTML drafts, each with its original attached',async()=>{
 const store=new Store(':memory:'),server=createApp(store).listen(0,'127.0.0.1');
 await new Promise(r=>server.on('listening',r));const base='http://127.0.0.1:'+server.address().port;
 try{
  const login=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'harish@fixl.test',password:'FixlDemo!2026'})});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const call=async(method,path,body)=>{const r=await fetch(base+path,{method,headers:{Cookie:cookie,'Content-Type':'application/json'},body:body&&JSON.stringify(body)});const j=await r.json();if(!r.ok)throw new Error(j.error);return j};
  const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([['a','b'],[1,2]]),'S1');
  const xlsx=new Uint8Array(XLSX.write(wb,{type:'array',bookType:'xlsx'})),pdf=makePdf([textPage('E2E')]);
  const r=await readEntries([asFile('in/spec.pdf',pdf),asFile('in/table.xlsx',xlsx)],{convert:convertWithEnv});
  const out=await importBatch(r.entries,{projectId:'hephestia',create:b=>call('POST','/api/artifacts',b),attach:(a,v,b)=>call('POST','/api/artifacts/'+a+'/versions/'+v+'/attachments',b)});
  for(const e of r.entries){
   const res=out[e.key];assert.equal(res.ok,true,e.path+' '+JSON.stringify(res));assert.equal(res.warning,undefined);
   const d=await call('GET','/api/artifacts/'+res.id);
   assert.equal(d.artifact.type,'html');
   const v=await call('GET','/api/artifacts/'+res.id+'/versions/'+d.versions[0].id);
   assert.equal(v.content.type,'html');assert.match(v.content.source,/^<!doctype html>/);
   const att=await call('GET','/api/artifacts/'+res.id+'/versions/'+d.versions[0].id+'/attachments');
   assert.equal(att.length,1);assert.equal(att[0].filename,e.path.split('/').pop());
  }
 }finally{await new Promise(r=>server.close(r));store.close()}
});
