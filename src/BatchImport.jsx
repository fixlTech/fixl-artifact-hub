import React from 'react';
import {CheckCircle2,AlertCircle,FileText,Code2,Layers,Paperclip} from 'lucide-react';

const TYPE={tracker:['Tracker',Layers],html:['HTML',Code2],text:['Text',FileText],file:['Attached file',Paperclip]};
const size=n=>n<1024?n+' B':n<1048576?(n/1024).toFixed(n<10240?1:0)+' KB':(n/1048576).toFixed(1)+' MB';

// Review list for a multi-file / folder import: tick what to create, see what was skipped and why,
// and, after a run, which files became drafts and which failed.
export default function BatchImport({entries,ignored,results,progress,disabled,onToggle,onTitle,onClear}){
 const ready=entries.filter(e=>!e.skip),skipped=entries.filter(e=>e.skip);
 return <div className="batch">
  <div className="batch-head">
   <span><b>{ready.length}</b> ready{skipped.length?<> · <b>{skipped.length}</b> skipped</>:null}{ignored?<> · {ignored} hidden/system file{ignored===1?'':'s'} ignored</>:null}</span>
   <button type="button" className="text-button" onClick={onClear} disabled={disabled}>Choose different files</button>
  </div>
  {progress&&<div className="notice" role="status">{progress.label||'Creating drafts…'} {progress.done} of {progress.total}</div>}
  {ready.length?<ul className="batch-list" aria-label="Files to import">
   {ready.map(e=>{const [label,Icon]=TYPE[e.type],r=results?.[e.key];
    return <li key={e.key} className={r?(r.ok?(r.warning?'warn':'ok'):'bad'):''}>
     <div className="batch-main">
      <input type="checkbox" checked={!!e.include||!!r?.ok} disabled={disabled||!!r?.ok} onChange={()=>onToggle(e.key)} aria-label={'Import '+e.path}/>
      <Icon size={15} aria-hidden="true"/>
      <input className="batch-title" value={e.title} maxLength={200} disabled={disabled||!!r?.ok} aria-label={'Title for '+e.path} aria-invalid={!e.title.trim()} title={e.path} onChange={ev=>onTitle(e.key,ev.target.value)}/>
     </div>
     <span className="batch-type" title={e.from?'Converted from '+e.from+' to an HTML preview':undefined}>{e.from?e.from+' → HTML':label}</span>
     <span className="batch-size">{size(e.size)}</span>
     <span className="batch-state">{r?(r.ok?(r.warning?<><AlertCircle size={14}/> {r.warning}</>:<><CheckCircle2 size={14}/> Draft created</>):<><AlertCircle size={14}/> {r.error}</>):(e.notice?<span className="batch-notice" title={e.notice}><AlertCircle size={14}/> {e.notice}</span>:e.attachment?<span className="batch-notice"><Paperclip size={13}/> Original attached</span>:'')}</span>
    </li>})}
  </ul>:<div className="notice">None of the selected files can be imported. Files must be between 1 byte and 2 MB.</div>}
  {skipped.length>0&&<details className="batch-skipped">
   <summary>{skipped.length} skipped</summary>
   <ul>{skipped.map(e=><li key={e.key}><span title={e.path}>{e.path}</span><em>{e.skip}</em></li>)}</ul>
  </details>}
  <p className="muted">Each file becomes its own draft in the chosen project. Any file type works. PDF, Word, Excel, Markdown, CSV, images and text are converted to an HTML preview that keeps their look, and the original is attached; JSON shaped like a tracker becomes a tracker. Hidden files such as .env or .git are never read.</p>
 </div>;
}
