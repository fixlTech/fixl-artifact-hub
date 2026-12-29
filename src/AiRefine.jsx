import React,{useEffect,useRef,useState} from 'react';
import {Sparkles,Loader2,MessageSquare,Check,X} from 'lucide-react';
import {LineDiff} from './VersionHistory.jsx';

// "Refine with AI": describe a change, review the AI's proposal as a before/after, then save it as a draft.
// The AI cannot save anything itself; nothing is published, submitted or shared from here.
export default function AiRefine({artifact,version,api,notify,onSaved,onOpenChat,isManager,goToSettings}){
 const [status,setStatus]=useState(null);
 const [instruction,setInstruction]=useState(''),[selection,setSelection]=useState(''),[model,setModel]=useState('');
 const [busy,setBusy]=useState(false),[saving,setSaving]=useState(false),[error,setError]=useState('');
 const [result,setResult]=useState(null),[keep,setKeep]=useState([]);
 const abort=useRef(null);

 useEffect(()=>{
  let live=true;setStatus(null);setResult(null);setError('');
  api('/ai/status?artifactId='+artifact.id).then(s=>{if(!live)return;setStatus(s);setModel(s.defaultModel||'')}).catch(()=>live&&setStatus({available:false}));
  return()=>{live=false};
 },[artifact.id]);
 // A different version or a new document makes an old proposal meaningless.
 useEffect(()=>{setResult(null);setError('')},[version?.id]);

 if(!status)return null;
 if(!status.available)return isManager?<section className="ai-refine ai-off"><h3><Sparkles size={15}/> Refine with AI</h3><p className="muted">AI is not set up yet. <button className="text-button" onClick={goToSettings}>Add a provider and key</button> to let people ask for changes here.</p></section>:null;
 if(status.artifact&&!status.artifact.enabled)return <section className="ai-refine ai-off"><h3><Sparkles size={15}/> Refine with AI</h3><p className="muted">AI is turned off for this project.</p></section>;
 const pinned=status.artifact?.pinnedModel;

 const ask=async e=>{
  e?.preventDefault();if(busy||!instruction.trim())return;
  setBusy(true);setError('');setResult(null);
  const ctl=new AbortController();abort.current=ctl;
  try{
   const r=await fetch('/api/ai/refine',{method:'POST',credentials:'same-origin',signal:ctl.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({artifactId:artifact.id,instruction,selection:selection||undefined,model:pinned?pinned.ref:model||undefined})});
   const data=await r.json().catch(()=>({}));
   if(!r.ok)throw new Error(data.error||'Request failed');
   setResult(data);setKeep(data.items?data.items.map((_,i)=>i):[]);
  }catch(err){if(err.name!=='AbortError')setError(err.message)}
  finally{setBusy(false);abort.current=null}
 };
 const cancel=()=>abort.current?.abort();
 const discard=async()=>{const id=result?.proposalId;setResult(null);if(id)api('/ai/refine/'+id,'DELETE').catch(()=>{})};
 const save=async()=>{
  setSaving(true);setError('');
  try{
   const out=await api('/ai/refine/'+result.proposalId+'/apply','POST',result.kind==='edits'?{accept:keep}:{});
   notify('Saved as a draft. Review it, then publish or submit it as usual.');
   setResult(null);setInstruction('');setSelection('');
   onSaved(out.draft?.id);
  }catch(err){setError(err.message)}
  finally{setSaving(false)}
 };
 const toggle=i=>setKeep(k=>k.includes(i)?k.filter(x=>x!==i):[...k,i].sort((a,b)=>a-b));
 const asVersion=source=>({content:{type:'text',source}});

 return <section className="ai-refine" id="ai-refine">
  <h3><Sparkles size={15}/> Refine with AI</h3>
  {!result&&<form onSubmit={ask}>
   <label>What should change?
    <textarea rows={3} value={instruction} maxLength={4000} disabled={busy} onChange={e=>setInstruction(e.target.value)} placeholder={artifact.type==='tracker'?'e.g. Login is now 60% complete and Export is blocked':'e.g. Change the launch date to 15 March and shorten the intro'}/>
   </label>
   {artifact.type!=='tracker'&&<details className="ai-focus"><summary>Only change one passage (optional)</summary>
    <textarea rows={3} value={selection} maxLength={20000} disabled={busy} onChange={e=>setSelection(e.target.value)} placeholder="Paste the passage here. The AI will change nothing outside it."/>
   </details>}
   <div className="ai-row">
    {pinned?<small className="muted">Model fixed for this project: {pinned.label}</small>
     :status.models.length>1&&<select value={model} disabled={busy} onChange={e=>setModel(e.target.value)} aria-label="Model">{status.models.map(m=><option key={m.ref} value={m.ref}>{m.label}</option>)}</select>}
    <span className="spacer"/>
    {busy?<button type="button" className="btn secondary" onClick={cancel}><X size={14}/> Cancel</button>:null}
    <button className="btn primary" type="submit" disabled={busy||!instruction.trim()}>{busy?<><Loader2 size={14} className="spin"/> Thinking…</>:<><Sparkles size={14}/> Suggest changes</>}</button>
   </div>
   <p className="muted ai-note">Nothing is saved until you accept. It saves a draft only; it never publishes.</p>
   <button type="button" className="text-button" onClick={()=>onOpenChat(artifact)}><MessageSquare size={13}/> Rather talk it through? Open the assistant</button>
  </form>}
  {error&&<div className="error" role="alert">{error}</div>}
  {result&&result.noChange&&<div className="ai-result"><p className="notice">{result.message}</p><div className="ai-row"><span className="spacer"/><button className="btn secondary" onClick={()=>setResult(null)}>Try again</button></div></div>}
  {result&&!result.noChange&&<div className="ai-result">
   <p className="ai-model">Suggested by {result.model.label}</p>
   {result.explanation&&<p>{result.explanation}</p>}
   {result.kind==='edits'&&result.items.map((it,i)=><div key={i} className={'ai-item '+(keep.includes(i)?'':'dropped')}>
    <label className="ai-keep"><input type="checkbox" checked={keep.includes(i)} onChange={()=>toggle(i)}/> Change {i+1}{it.occurrences>1&&<small className="muted"> · replaces all {it.occurrences} places</small>}</label>
    <LineDiff before={asVersion(it.find)} after={asVersion(it.replace)}/>
    {it.before&&<small className="muted ai-context" title="Text just before this change">…{it.before}</small>}
   </div>)}
   {result.kind==='rows'&&<LineDiff before={asVersion(result.before)} after={asVersion(result.after)}/>}
   <div className="ai-row">
    <button className="btn secondary" onClick={discard} disabled={saving}>Discard</button>
    <span className="spacer"/>
    <button className="btn primary" onClick={save} disabled={saving||(result.kind==='edits'&&!keep.length)}>{saving?<Loader2 size={14} className="spin"/>:<Check size={14}/>} Save as draft{result.kind==='edits'?' ('+keep.length+' of '+result.items.length+')':''}</button>
   </div>
  </div>}
 </section>;
}
