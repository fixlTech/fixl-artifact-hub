// Turns a pile of files (several picked files, or a whole folder) into artifact drafts. Any file type is accepted.
//  - .html/.htm is kept as the HTML artifact it already is, and a .json shaped like a tracker becomes a tracker.
//  - Everything else is converted to an HTML page for the preview (see convert.js: PDF, Word, Excel, Markdown,
//    CSV, images, plain text and code) and the original file is attached to the same draft.
//  - A file that cannot be converted still imports: readable text stays a text draft, anything else becomes a
//    draft that carries the original as an attachment. Nothing is refused because of its type.
// Pure logic, no DOM or network, so it can be tested directly.

export const MAX_FILE_BYTES=2_000_000;      // per file: server limit for both text source and an attachment
export const MAX_TOTAL_BYTES=50_000_000;    // per import, so a huge folder cannot exhaust the browser's memory
export const MAX_FILES=100;                 // one batch; keeps the run short and the review list readable
const HTML_FILE=/\.html?$/i, JSON_FILE=/\.json$/i;
const SYSTEM_FILE=/^(thumbs\.db|desktop\.ini)$/i;

export const relPath=f=>f.webkitRelativePath||f.name;
const stripExt=p=>p.replace(/\.[^./]+$/,'');
// Server limit for a title is 200 characters; keep the end of a long path, which is the distinctive part.
const clampTitle=t=>{t=t.trim();return t.length>200?'…'+t.slice(-199):t};

// Hidden files and folders (.git, .env, .DS_Store), dependency folders and OS clutter are never imported.
export function isIgnored(path){
 const parts=path.split('/');
 return parts.some(p=>p.startsWith('.')||p==='node_modules')||SYSTEM_FILE.test(parts[parts.length-1]);
}

// Same shape check the single-file importer uses. An empty list is not treated as a tracker.
export function trackerRows(data){
 const rows=Array.isArray(data)?data:data?.rows;
 if(!Array.isArray(rows)||!rows.length)return null;
 return rows.every(r=>r&&typeof r.id==='string'&&typeof r.feature==='string'&&typeof r.owner==='string'&&typeof r.status==='string'&&typeof r.progress==='number')?rows:null;
}

// Strict UTF-8: returns the text, or null when the bytes are not readable text (binary, UTF-16, ...).
export function decodeText(bytes){
 try{const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);return text.includes('\u0000')?null:text}catch{return null}
}

const kb=n=>n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KB':(n/1048576).toFixed(1)+' MB';
const attachmentNote=(name,size)=>'Imported file: '+name+'\nSize: '+kb(size)+'\n\nThis file is not plain text, so its contents were not converted. The original is attached to this version: open the Attachments tab to download it. Replace this text with a summary if you like.';

export async function toBase64(file){
 const bytes=new Uint8Array(await file.arrayBuffer());let s='';
 for(let i=0;i<bytes.length;i+=0x8000)s+=String.fromCharCode(...bytes.subarray(i,i+0x8000));
 return btoa(s);
}

function assignTitles(ready){
 const base=ready.map(e=>clampTitle(stripExt(e.path)));
 const counts=new Map();for(const t of base)counts.set(t,(counts.get(t)||0)+1);
 const used=new Set();
 ready.forEach((e,i)=>{
  const wanted=counts.get(base[i])>1?clampTitle(e.path):base[i];   // a.md and a.pdf keep their extensions
  let title=wanted,n=2;while(used.has(title))title=clampTitle(wanted+' ('+n++ +')');
  used.add(title);e.title=title;
 });
}

// Reads and classifies every file. Returns the entries (ready or skipped with a reason) and how many
// hidden/system files were dropped without being listed.
// `convert({name,path,bytes,text})` is optional; it returns {html,from} or null (see convert.js).
export async function readEntries(files,{convert,onProgress}={}){
 const list=[...files].sort((a,b)=>relPath(a).localeCompare(relPath(b)));
 const entries=[];let ignored=0,ready=0,total=0;

 let seen=0;
 for(const f of list){
  onProgress?.(seen++,list.length);
  const path=relPath(f),entry={key:path+'|'+f.size+'|'+entries.length,path,size:f.size};
  if(isIgnored(path)){ignored++;continue}
  entries.push(entry);
  if(f.size>MAX_FILE_BYTES){entry.skip='Larger than 2 MB';continue}
  if(!f.size){entry.skip='Empty file';continue}
  if(ready>=MAX_FILES){entry.skip='Over the '+MAX_FILES+'-file limit for one import';continue}
  if(total+f.size>MAX_TOTAL_BYTES){entry.skip='Over the 50 MB total for one import';continue}
  let bytes;try{bytes=new Uint8Array(await f.arrayBuffer())}catch{entry.skip='Could not be read';continue}
  const source=decodeText(bytes),filename=(f.name||path.split('/').pop()).slice(-150),original={filename,file:f};
  if(source!==null&&!source.trim()){entry.skip='Empty file';continue}
  let rows=null;
  if(source!==null&&JSON_FILE.test(path)){try{rows=trackerRows(JSON.parse(source))}catch{}}
  if(source!==null&&HTML_FILE.test(path)){entry.type='html';entry.content={type:'html',source}}   // already a web page: keep it as written
  else if(rows){entry.type='tracker';entry.content={type:'tracker',rows}}
  else{
   let converted=null;
   if(convert){
    try{converted=await convert({name:f.name||filename,path,bytes,text:source});if(!converted&&source===null)entry.notice='No preview for this file type. The original is attached.'}
    catch(err){entry.notice='No preview could be made ('+(err?.message||'unreadable file')+'). The original is attached.'}
   }
   if(converted){entry.type='html';entry.from=converted.from;entry.content={type:'html',source:converted.html};entry.attachment=original}
   else if(source===null){entry.type='file';entry.content={type:'text',source:attachmentNote(f.name||filename,f.size)};entry.attachment=original}
   else{entry.type='text';entry.content={type:'text',source};if(entry.notice)entry.attachment=original}
  }
  entry.include=true;ready++;total+=f.size;
 }
 onProgress?.(list.length,list.length);
 assignTitles(entries.filter(e=>!e.skip));
 return {entries,ignored};
}

// Entries still to be created: ready, ticked, and not already created by an earlier attempt.
export const pending=(entries,results)=>entries.filter(e=>!e.skip&&e.include&&!results?.[e.key]?.ok);

// Creates the drafts one after another. One failure never stops the rest; every outcome is returned.
// `attach(artifactId,versionId,{filename,base64})` stores an original file on the draft it belongs to.
export async function importBatch(entries,{projectId,create,attach,onProgress,results={}}){
 const todo=pending(entries,results),out={...results};let done=0;
 for(const e of todo){
  try{
   const r=await create({projectId,title:e.title.trim(),content:e.content,origin:'import'});
   const res={ok:true,id:r.artifact.id};
   if(e.attachment){
    // The draft exists at this point. If only the attachment fails, say so rather than pretend all is well.
    try{await attach(r.artifact.id,r.version.id,{filename:e.attachment.filename,base64:await toBase64(e.attachment.file)})}
    catch(err){res.warning='Draft created, but the original file could not be attached: '+(err?.message||'failed')}
   }
   out[e.key]=res;
  }catch(err){out[e.key]={ok:false,error:err?.message||'Failed'}}
  onProgress?.(++done,todo.length);
 }
 return out;
}
