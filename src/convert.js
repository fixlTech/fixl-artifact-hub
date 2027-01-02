// Converts an uploaded document into one self-contained HTML page for the artifact preview.
//  - PDF   : every page is drawn to an image, so the page looks exactly like the original.
//  - Word  : .docx through mammoth (headings, lists, tables, links, inline images).
//  - Excel : .xlsx / .xlsm / .xls / .ods through SheetJS, one table per sheet, merged cells kept.
//  - Markdown, CSV/TSV, images, and any readable text (shown exactly as written, never reflowed).
// Anything else returns null and the caller keeps the original as an attachment.
//
// The page CSS uses relative units (em, rem, %) and fluid images/tables, so it scales with the width of
// the preview instead of being tied to a fixed pixel size. Output is plain HTML + CSS (no scripts).
//
// Nothing here touches the DOM directly. Canvas and PDF.js come in through `env`, which lets the same code
// run in the browser (see convertBrowser.js) and in the tests.
import {Marked} from 'marked';
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';

// The artifact schema allows 2,000,000 characters of HTML source; stay clear of it.
export const HTML_BUDGET=1_900_000;
export const MAX_PDF_PAGES=60;
const IMAGE_MIME={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',jpe:'image/jpeg',gif:'image/gif',webp:'image/webp',bmp:'image/bmp',avif:'image/avif',svg:'image/svg+xml',ico:'image/x-icon'};
const ext=name=>(name.match(/\.([^./\\]+)$/)||[])[1]?.toLowerCase()||'';
const startsWith=(bytes,sig)=>sig.every((b,i)=>bytes[i]===b);

export const esc=s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
export function bytesToBase64(bytes){let s='';for(let i=0;i<bytes.length;i+=0x8000)s+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(s)}
const dataUrl=(mime,bytes)=>'data:'+mime+';base64,'+bytesToBase64(bytes);
// Links that could run script are dropped; everything else is left alone.
const unsafeUrl=u=>/^\s*(javascript|vbscript|data):/i.test(u||'')&&!/^\s*data:image\//i.test(u||'');
const stripUnsafeAttrs=html=>html.replace(/\s(href|src|xlink:href)\s*=\s*("|')\s*(?:javascript|vbscript):[^"']*\2/gi,'');

// ---- page shell: relative-unit CSS shared by every converted document ----
const CSS=`*{box-sizing:border-box}
html{font-size:100%;-webkit-text-size-adjust:100%}
body{margin:0;padding:1.25em;font:1rem/1.6 system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#1c2033;background:#fff;overflow-wrap:anywhere}
.doc{max-width:60em;margin:0 auto}
.doc.wide{max-width:none}
img,svg,video{max-width:100%;height:auto}
h1,h2,h3,h4,h5,h6{line-height:1.25;margin:1.4em 0 .5em}
h1{font-size:2em}h2{font-size:1.5em}h3{font-size:1.25em}h4,h5,h6{font-size:1em}
p,ul,ol,blockquote,pre,table,figure{margin:0 0 1em}
ul,ol{padding-left:1.6em}
a{color:#3b3aa0}
blockquote{margin-left:0;padding:.1em 1em;border-left:.25em solid #d6d9e4;color:#4a5068}
hr{border:0;border-top:1px solid #d6d9e4;margin:1.5em 0}
table{border-collapse:collapse;font-size:inherit;max-width:100%}
th,td{border:1px solid #d6d9e4;padding:.4em .7em;vertical-align:top;text-align:left}
th{background:#f3f4f9}
.doc td>p,.doc th>p{margin:0}.doc td>p+p,.doc th>p+p{margin-top:.5em}
.scroll{overflow-x:auto;max-width:100%;margin-bottom:1em}
pre,code,kbd{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace}
code{font-size:.9em;background:#f3f4f9;padding:.1em .3em;border-radius:.25em}
pre{white-space:pre-wrap;word-break:break-word;font-size:.875em;line-height:1.5}
pre code{background:none;padding:0;font-size:1em}
.plain{margin:0}
.pg{margin:0 0 1em;background:#fff;box-shadow:0 .06em .3em rgba(0,0,0,.25)}
.pg img{display:block;width:100%;height:auto}
.vh{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
.photo{display:block;margin:0 auto}
.note{padding:.6em .9em;border-radius:.4em;background:#f3f3fc;color:#5c579a;border:1px solid #e9e8f9;font-size:.875em;margin:0 0 1em}
.sheet h2{font-size:1.1em;margin:1.2em 0 .5em}
.sheet td,.sheet th{white-space:pre-wrap}`;
export function page(body,{title='',className='doc',note=''}={}){
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+esc(title)+'</title><style>'+CSS+'</style></head><body><div class="'+className+'">'+(note?'<p class="note">'+esc(note)+'</p>':'')+body+'</div></body></html>';
}
const fits=html=>html.length<=HTML_BUDGET;
const BLANK_GIF='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

// ---- text, code, logs, JSON, XML, YAML ... : shown exactly as written ----
function textToHtml(text,name){
 let note='',body=text;
 const room=()=>HTML_BUDGET-page('<pre class="plain"></pre>',{title:name}).length-2000;
 if(esc(body).length>room()){let lo=0,hi=body.length;while(lo<hi){const mid=(lo+hi+1)>>1;if(esc(body.slice(0,mid)).length<=room())lo=mid;else hi=mid-1}body=body.slice(0,lo);note='The document is long, so only the beginning is shown here. The full original is attached.'}
 return {html:page('<pre class="plain">'+esc(body)+'</pre>',{title:name,note}),from:'Text'};
}

// ---- Markdown ----
const md=new Marked({gfm:true,renderer:{
 html:({text})=>esc(text),                                               // raw HTML in Markdown is shown as text
 link({href,title,tokens}){const inner=this.parser.parseInline(tokens);return unsafeUrl(href)?inner:'<a href="'+esc(href)+'"'+(title?' title="'+esc(title)+'"':'')+' rel="noreferrer noopener">'+inner+'</a>'},
 image({href,title,text}){return unsafeUrl(href)?esc(text):'<img src="'+esc(href)+'" alt="'+esc(text)+'"'+(title?' title="'+esc(title)+'"':'')+'>'},
}});
function markdownToHtml(text,name){
 const html=page(md.parse(text,{async:false}),{title:name});
 return fits(html)?{html,from:'Markdown'}:textToHtml(text,name);
}

// ---- CSV / TSV ----
export function parseDelimited(text,delim){
 const rows=[];let row=[],cell='',quoted=false;
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(quoted){if(c==='"'){if(text[i+1]==='"'){cell+='"';i++}else quoted=false}else cell+=c}
  else if(c==='"'&&cell==='')quoted=true;
  else if(c===delim){row.push(cell);cell=''}
  else if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;row.push(cell);rows.push(row);row=[];cell=''}
  else cell+=c;
 }
 if(cell!==''||row.length){row.push(cell);rows.push(row)}
 return rows;
}
function csvToHtml(text,name,delim){
 const first=text.split(/\r?\n/,1)[0]||'';
 if(delim===','&&!first.includes(',')&&first.includes(';'))delim=';';
 const rows=parseDelimited(text,delim);
 // Counted with a loop, not Math.max(...rows.map(...)): a big CSV is one argument
 // per row, and a few tens of thousands of rows overflow the call stack.
 let cols=1;for(const r of rows)if(r.length>cols)cols=r.length;
 const cells=(r,tag)=>'<tr>'+Array.from({length:cols},(_,i)=>'<'+tag+'>'+esc(r[i]??'')+'</'+tag+'>').join('')+'</tr>';
 let shown=rows.length,html;
 const build=n=>page('<div class="scroll"><table>'+(rows.length?'<thead>'+cells(rows[0],'th')+'</thead>':'')+'<tbody>'+rows.slice(1,n).map(r=>cells(r,'td')).join('')+'</tbody></table></div>',{title:name,className:'doc wide',note:n<rows.length?'Showing the first '+(n-1)+' of '+(rows.length-1)+' rows. The full file is attached.':''});
 html=build(shown);
 while(!fits(html)&&shown>2){shown=Math.floor(shown*0.8);html=build(shown)}
 return {html,from:delim==='\t'?'TSV':'CSV'};
}

// ---- Word ----
async function docxToHtml(bytes,name){
 // mammoth's Node build reads {buffer}; its browser build reads {arrayBuffer}.
 const input=typeof Buffer!=='undefined'?{buffer:Buffer.from(bytes)}:{arrayBuffer:bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)};
 const run=withImages=>mammoth.convertToHtml(input,withImages
  ?{convertImage:mammoth.images.imgElement(async img=>({src:'data:'+img.contentType+';base64,'+await img.read('base64')}))}
  :{convertImage:mammoth.images.imgElement(async()=>({src:BLANK_GIF,alt:'(image omitted)'}))});
 let r=await run(true),body=stripUnsafeAttrs(r.value),note='';
 let html=page(body,{title:name});
 if(!fits(html)){r=await run(false);body=stripUnsafeAttrs(r.value);note='Images were left out of this preview to keep it small. The original document is attached.';html=page(body,{title:name,note})}
 if(!fits(html))throw new Error('The document is too large to preview as a web page');
 return {html,from:'Word'};
}

// ---- Excel / OpenDocument spreadsheets ----
function sheetsToHtml(bytes,name){
 const wb=XLSX.read(bytes,{type:'array',cellDates:false});
 const hidden=i=>wb.Workbook?.Sheets?.[i]?.Hidden;
 const names=wb.SheetNames.filter((_,i)=>!hidden(i));
 const render=(limit)=>names.map(n=>{
  const ws=wb.Sheets[n],ref=ws['!ref'];let note='';
  if(ref&&limit){const r=XLSX.utils.decode_range(ref);if(r.e.r-r.s.r+1>limit){const cut={...ws,'!ref':XLSX.utils.encode_range({s:r.s,e:{r:r.s.r+limit-1,c:r.e.c}})};return {n,table:XLSX.utils.sheet_to_html(cut,{header:'',footer:''}),cut:true}}}
  return {n,table:ws['!ref']?XLSX.utils.sheet_to_html(ws,{header:'',footer:''}):'<table><tr><td></td></tr></table>',note};
 });
 const build=sheets=>page(sheets.map(s=>'<section class="sheet"><h2>'+esc(s.n)+'</h2><div class="scroll">'+stripUnsafeAttrs(s.table)+'</div></section>').join(''),{title:name,className:'doc wide sheets',note:sheets.some(s=>s.cut)?'Large sheets are cut to their first rows in this preview. The full workbook is attached.':''});
 let limit=0,html=build(render(0));
 for(limit=5000;!fits(html)&&limit>=10;limit=Math.floor(limit/2))html=build(render(limit));
 if(!fits(html))throw new Error('The workbook is too large to preview');
 if(!names.length)throw new Error('The workbook has no visible sheets');
 return {html,from:'Excel'};
}

// ---- images ----
async function imageToHtml(bytes,mime,name,env){
 const budget=HTML_BUDGET-4000;
 let url=dataUrl(mime,bytes);
 if(url.length>budget){
  if(mime==='image/svg+xml'||!env.loadImage)throw new Error('The image is too large to preview');
  const img=await env.loadImage(bytes,mime);
  url=null;
  for(const [w,q] of [[2000,.85],[1500,.75],[1100,.65],[800,.5]]){
   const s=Math.min(1,w/img.width),cw=Math.max(1,Math.round(img.width*s)),ch=Math.max(1,Math.round(img.height*s));
   const {ctx,toDataURL}=env.createCanvas(cw,ch);ctx.fillStyle='#fff';ctx.fillRect(0,0,cw,ch);ctx.drawImage(img.image,0,0,cw,ch);
   const u=toDataURL('image/jpeg',q);if(u.length<=budget){url=u;break}
  }
  if(!url)throw new Error('The image is too large to preview');
 }
 return {html:page('<img class="photo" src="'+url+'" alt="'+esc(name)+'">',{title:name,className:'doc wide'}),from:'Image'};
}

// ---- PDF: one image per page so the layout, fonts and graphics are exactly as in the original ----
async function pdfToHtml(bytes,name,env){
 if(!env.pdfjs||!env.createCanvas)throw new Error('PDF preview is not available here');
 const pdf=await env.pdfjs.getDocument({data:bytes.slice(),...(env.pdfOptions||{})}).promise;
 try{
  const count=pdf.numPages,total=Math.min(count,MAX_PDF_PAGES);
  const presets=[{w:1100,q:.78},{w:900,q:.66},{w:720,q:.55}];
  const room=HTML_BUDGET-page('',{title:name}).length-60000;       // keep room for hidden text and the note
  let result=null;
  for(let p=0;p<presets.length&&!result;p++){
   const {w,q}=presets[p],last=p===presets.length-1,pages=[];let size=0,overflow=false;
   for(let n=1;n<=total;n++){
    const pg=await pdf.getPage(n);
    const base=pg.getViewport({scale:1}),vp=pg.getViewport({scale:Math.min(3,w/base.width)});
    const cw=Math.ceil(vp.width),ch=Math.ceil(vp.height),{canvas,ctx,toDataURL}=env.createCanvas(cw,ch);
    ctx.fillStyle='#fff';ctx.fillRect(0,0,cw,ch);
    await pg.render({canvasContext:ctx,canvas,viewport:vp}).promise;
    const url=toDataURL('image/jpeg',q);
    let text='';try{const tc=await pg.getTextContent();text=tc.items.map(i=>i.str).join(' ').replace(/\s+/g,' ').trim()}catch{}
    pg.cleanup();
    if(size+url.length>room){overflow=true;break}
    size+=url.length;pages.push({n,url,cw,ch,text});
   }
   if(!overflow||last)result={pages,truncated:overflow||total<count};
  }
  if(!result.pages.length)throw new Error('The first page is too large to preview');
  let hiddenBudget=40000;
  const body=result.pages.map(pg=>{
   const t=pg.text.slice(0,Math.max(0,Math.min(pg.text.length,hiddenBudget)));hiddenBudget-=t.length;
   return '<figure class="pg"><img src="'+pg.url+'" width="'+pg.cw+'" height="'+pg.ch+'" alt="Page '+pg.n+' of '+count+'">'+(t?'<figcaption class="vh">'+esc(t)+'</figcaption>':'')+'</figure>';
  }).join('');
  const note=result.truncated?'This preview shows the first '+result.pages.length+' of '+count+' pages. The full PDF is attached.':'';
  const html=page(body,{title:name,className:'doc pdf',note});
  if(!fits(html))throw new Error('The PDF is too large to preview');
  return {html,from:'PDF'};
 }finally{await pdf.destroy?.()}
}

// Returns {html, from} for a file that can be previewed as a page, or null when its type has no converter.
// `bytes` is a Uint8Array; `text` is the decoded text when the bytes are readable UTF-8, otherwise null.
export async function convertFile({name,bytes,text},env={}){
 const e=ext(name);
 if(startsWith(bytes,[0x25,0x50,0x44,0x46,0x2d])||e==='pdf')return pdfToHtml(bytes,name,env);          // %PDF-
 if(IMAGE_MIME[e])return imageToHtml(bytes,IMAGE_MIME[e],name,env);
 if(e==='docx'||e==='docm')return docxToHtml(bytes,name);
 if(['xlsx','xlsm','xls','xlsb','ods'].includes(e))return sheetsToHtml(bytes,name);
 if(text===null)return null;                                                                               // some other binary
 if(e==='md'||e==='markdown')return markdownToHtml(text,name);
 if(e==='csv')return csvToHtml(text,name,',');
 if(e==='tsv')return csvToHtml(text,name,'\t');
 return textToHtml(text,name);
}
