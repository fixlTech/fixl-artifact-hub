import React,{useEffect,useMemo,useState} from 'react';
import {RotateCcw,Trash2,Pencil} from 'lucide-react';
import {diffLines,diffStats,withContext} from './lineDiff.js';

const when=s=>s?new Date(s).toLocaleString('en-IN',{hour:'numeric',minute:'2-digit'}):'';
const stamp=s=>s?new Date(s).toLocaleString('en-IN',{day:'numeric',month:'short',year:'numeric',hour:'numeric',minute:'2-digit'}):'—';
const sameDay=(a,b)=>a.toDateString()===b.toDateString();
function dayLabel(s){
 const d=new Date(s),t=new Date(),y=new Date(t.getTime()-86400000);
 return sameDay(d,t)?'Today':sameDay(d,y)?'Yesterday':d.toLocaleDateString('en-IN',{day:'numeric',month:'long',year:'numeric'});
}
const sourceOf=v=>{const c=v?.content;return typeof c?.source==='string'?c.source:JSON.stringify(c||{},null,2)};
const clip=t=>t.length>400?t.slice(0,400)+'… ('+t.length.toLocaleString()+' characters)':t;
export const versionTitle=v=>v.label||'Version '+v.number;

// Highlighted line-by-line changes between two versions.
export function LineDiff({before,after}){
 const rows=useMemo(()=>diffLines(sourceOf(before),sourceOf(after)),[before,after]);
 const stats=diffStats(rows),shown=useMemo(()=>withContext(rows),[rows]);
 if(stats.same)return <p className="muted">These two versions are identical.</p>;
 return <div className="line-diff">
  <p className="diff-counts"><span className="plus">+{stats.added.toLocaleString()} added</span> <span className="minus">−{stats.removed.toLocaleString()} removed</span></p>
  <div className="diff-lines" role="table" aria-label="Changes">
   {shown.map((r,i)=>r.type==='gap'
    ?<div key={i} className="diff-gap">{r.count.toLocaleString()} unchanged line{r.count===1?'':'s'}</div>
    :<div key={i} className={'diff-line '+r.type}><span className="ln">{r.a??''}</span><span className="ln">{r.b??''}</span><span className="sign">{r.type==='add'?'+':r.type==='del'?'−':' '}</span><code>{clip(r.text)||' '}</code></div>)}
  </div>
 </div>;
}

// Version history in the style of Google Docs: a timeline grouped by day on the left, and on the
// right the chosen version with its name, what changed compared with another version, and the
// actions that apply to it.
export default function VersionHistory({artifactId,versions,version,published,user,manager,canEdit,canNameAny,busy,api,Badge,Avatar,Diff,onChoose,onName,onRestore,onDelete}){
 const [against,setAgainst]=useState('prev'),[other,setOther]=useState(null),[loading,setLoading]=useState(false),[error,setError]=useState('');
 const [draftName,setDraftName]=useState('');
 useEffect(()=>{setDraftName(version?.label||'')},[version?.id,version?.label]);
 const ordered=useMemo(()=>[...versions].sort((a,b)=>b.number-a.number),[versions]);
 const groups=useMemo(()=>{const out=[];for(const v of ordered){const day=dayLabel(v.updated);const g=out[out.length-1];if(g&&g.day===day)g.items.push(v);else out.push({day,items:[v]})}return out},[ordered]);
 const previous=version?ordered.find(v=>v.number<version.number):null;
 const compareId=!version?null:against==='prev'?previous?.id:against==='published'?published?.id:against;
 useEffect(()=>{
  let live=true;setOther(null);setError('');
  if(!compareId||compareId===version?.id)return;
  setLoading(true);
  api('/artifacts/'+artifactId+'/versions/'+compareId).then(v=>live&&setOther(v)).catch(e=>live&&setError(e.message)).finally(()=>live&&setLoading(false));
  return()=>{live=false};
 },[compareId,version?.id]);
 if(!ordered.length)return <div className="pad"><p className="muted">No versions yet.</p></div>;
 const canName=version&&(canNameAny||version.author_id===user.id);
 const isCurrent=version&&published&&version.id===published.id;
 const canRestore=canEdit&&version&&['published','superseded'].includes(version.state)&&!isCurrent;
 const compareLabel=against==='prev'?(previous?versionTitle(previous):'nothing'):against==='published'?'the current version':versionTitle(ordered.find(v=>v.id===against)||{number:'?'});
 return <div className="history">
  <nav className="history-list" aria-label="Version history">
   {groups.map(g=><div key={g.day}>
    <h4 className="history-day">{g.day}</h4>
    {g.items.map(v=><button key={v.id} className={'history-item '+(v.id===version?.id?'chosen':'')} onClick={()=>onChoose(v.id)} aria-current={v.id===version?.id}>
     <span className="history-top"><b>{versionTitle(v)}</b>{published&&v.id===published.id&&<span className="badge published">Current</span>}</span>
     <span className="history-meta"><Avatar name={v.author}/>{v.author} · {when(v.updated)}</span>{v.ai_model&&<span className="ai-chip" title={v.ai_prompt?'Asked: '+v.ai_prompt:''}>AI-assisted · {v.ai_model}</span>}
     <span className="history-state"><Badge state={v.state}/>{v.label&&<small>v{v.number}</small>}</span>
    </button>)}
   </div>)}
  </nav>
  {version&&<section className="history-detail">
   <header>
    <h3>{versionTitle(version)}{version.label&&<small className="muted"> · v{version.number}</small>}</h3>
    <p className="muted">{stamp(version.updated)} · {versions.find(v=>v.id===version.id)?.author||'Unknown'}{isCurrent?' · this is the current version':''}</p>
    {canName&&<form className="name-form" onSubmit={e=>{e.preventDefault();onName(version.id,draftName)}}>
     <input value={draftName} maxLength={80} placeholder="Name this version (optional)" aria-label="Version name" onChange={e=>setDraftName(e.target.value)}/>
     <button className="btn secondary" type="submit" disabled={busy||draftName.trim()===(version.label||'')}><Pencil size={14}/> {draftName.trim()?'Save name':'Clear name'}</button>
    </form>}
    {version.ai_model&&<p className="ai-note"><b>AI-assisted</b> · drafted with {version.ai_model}{version.ai_prompt?<> from the request: <i>“{version.ai_prompt}”</i></>:null}. It is a draft: a person reviews it before it goes anywhere.</p>}{version.summary&&<p className="history-summary">{version.summary}</p>}
   </header>
   <div className="history-compare">
    <label>Changes compared with
     <select value={against} onChange={e=>setAgainst(e.target.value)}>
      <option value="prev">Previous version{previous?' ('+versionTitle(previous)+')':''}</option>
      {published&&published.id!==version.id&&<option value="published">Current version</option>}
      {ordered.filter(v=>v.id!==version.id&&v.id!==previous?.id&&v.id!==published?.id).map(v=><option key={v.id} value={v.id}>{versionTitle(v)} · {when(v.updated)}</option>)}
     </select>
    </label>
   </div>
   <div className="history-diff">
    {!compareId?<p className="muted">{against==='prev'?'This is the first version, so there is nothing earlier to compare with.':'Nothing to compare with.'}</p>
     :compareId===version.id?<p className="muted">This is the version you are comparing with.</p>
     :error?<div className="error">{error}</div>
     :loading||!other?<p className="muted">Loading changes…</p>
     :version.content?.type==='tracker'?<><h4>Compared with {compareLabel}</h4><Diff base={other} next={version}/></>
     :<><h4>Compared with {compareLabel}</h4><LineDiff before={other} after={version}/></>}
   </div>
   <div className="history-actions">
    {canRestore&&<button className="btn primary" disabled={busy} onClick={onRestore}><RotateCcw size={15}/> Restore this version</button>}
    {canRestore&&<small className="muted">Creates a new draft from it. Nothing is overwritten, and the current version stays live until a new one is published.</small>}
    {manager&&!isCurrent&&<button className="btn secondary" disabled={busy} onClick={onDelete}><Trash2 size={15}/> Delete this version</button>}
   </div>
  </section>}
 </div>;
}
