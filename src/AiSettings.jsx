import React,{useEffect,useState} from 'react';
import {Sparkles,Plus,Trash2,Loader2,Check,KeyRound,ShieldCheck} from 'lucide-react';

// Manager-only page: which AI services and models the company uses, the keys (saved encrypted, never shown
// again), limits, usage, and per-project switches. Model names change often, so the lists are editable.
const ANTHROPIC_MODELS='claude-sonnet-5-6 | Claude Sonnet 5.6 \u00b7 balanced\nclaude-haiku-5-5 | Claude Haiku 5.5 \u00b7 fast\nclaude-opus-5-6 | Claude Opus 5.6 \u00b7 most capable';
const PRESETS=[
 {name:'Anthropic (Claude)',kind:'anthropic',baseUrl:'',models:ANTHROPIC_MODELS},
 {name:'OpenAI',kind:'openai',baseUrl:'https://api.openai.com/v1',models:''},
 {name:'Google Gemini (OpenAI-compatible)',kind:'openai',baseUrl:'https://generativelanguage.googleapis.com/v1beta/openai/',models:''},
 {name:'Local model (Ollama)',kind:'openai',baseUrl:'http://localhost:11434/v1',models:''},
 {name:'Other OpenAI-compatible service',kind:'openai',baseUrl:'',models:''}
];
// "model-id | Label | max output tokens" per line  <->  [{id,label,maxTokens}]
const parseModels=text=>text.split('\n').map(l=>l.trim()).filter(Boolean).map(l=>{const [id,label,max]=l.split('|').map(x=>x.trim());const m={id};if(label)m.label=label;if(max&&/^\d+$/.test(max))m.maxTokens=Number(max);return m});
const showModels=models=>(models||[]).map(m=>[m.id,m.label||'',m.maxTokens||''].join(' | ').replace(/( \| )+$/,'')).join('\n');
const num=n=>Number(n||0).toLocaleString();

export default function AiSettings({api,notify}){
 const [data,setData]=useState(null),[err,setErr]=useState('');
 const [form,setForm]=useState(null),[saving,setSaving]=useState(false);
 const [testing,setTesting]=useState(false),[testResult,setTestResult]=useState(null),[testModel,setTestModel]=useState('');

 const load=async()=>{
  try{
   const d=await api('/ai/settings');setData(d);
   setForm({
    enabled:d.config.enabled,defaultModel:d.config.defaultModel,fallbackModel:d.config.fallbackModel,
    perHour:d.config.limits.perHour,monthlyTokens:d.config.limits.monthlyTokens,
    providers:d.config.providers.filter(p=>!p.env).map(p=>({id:p.id,label:p.label,kind:p.kind,baseUrl:p.baseUrl,keySet:p.keySet,keyBroken:p.keyBroken,apiKey:'',clearKey:false,models:showModels(p.models)}))
   });
   setTestModel(m=>m||d.models[0]?.ref||'');setErr('');
  }catch(e){setErr(e.message)}
 };
 useEffect(()=>{load()},[]);
 if(err)return <div className="error">{err}</div>;
 if(!data||!form)return <div className="loading">Loading AI settings…</div>;

 const envProviders=data.config.providers.filter(p=>p.env);
 const setProvider=(i,patch)=>setForm(f=>({...f,providers:f.providers.map((p,j)=>j===i?{...p,...patch}:p)}));
 const addProvider=name=>{const pr=PRESETS.find(p=>p.name===name);if(!pr)return;setForm(f=>({...f,providers:[...f.providers,{id:undefined,label:pr.name,kind:pr.kind,baseUrl:pr.baseUrl,keySet:false,apiKey:'',clearKey:false,models:pr.models}]}))};
 const removeProvider=i=>setForm(f=>({...f,providers:f.providers.filter((_,j)=>j!==i)}));

 const save=async e=>{
  e.preventDefault();setSaving(true);
  try{
   const body={
    enabled:form.enabled,defaultModel:form.defaultModel,fallbackModel:form.fallbackModel,
    limits:{perHour:Number(form.perHour)||1,monthlyTokens:Number(form.monthlyTokens)||0},
    providers:form.providers.map(p=>({...(p.id?{id:p.id}:{}),label:p.label,kind:p.kind,baseUrl:p.baseUrl.trim(),...(p.apiKey.trim()?{apiKey:p.apiKey.trim()}:{}),...(p.clearKey?{clearKey:true}:{}),models:parseModels(p.models)}))
   };
   await api('/ai/settings','PUT',body);
   await load();notify('AI settings saved');
  }catch(ex){notify(ex.message,true)}finally{setSaving(false)}
 };
 const runTest=async()=>{
  setTesting(true);setTestResult(null);
  try{setTestResult(await api('/ai/settings/test','POST',{model:testModel}))}catch(ex){setTestResult({ok:false,error:ex.message})}finally{setTesting(false)}
 };
 const setProject=async(p,patch)=>{
  try{await api('/ai/projects/'+p.id,'PUT',{enabled:patch.enabled??p.enabled,model:'model' in patch?patch.model:p.model});await load()}catch(ex){notify(ex.message,true)}
 };

 const u=data.usage,cap=u.monthlyTokens,pct=cap?Math.min(100,Math.round(u.used/cap*100)):0;
 const modelOptions=data.models;
 return <>
  <div className="page-heading"><div><h1>AI settings</h1><p>Choose which AI services people can use inside Fixl, set limits, and see what is being used.</p></div></div>

  <form className="panel pad ai-settings" onSubmit={save}>
   <div className="section-head"><div><h2><Sparkles size={17}/> Services and models</h2><p className="muted">People never see these keys. Keys are saved encrypted on the server and cannot be read back.</p></div>
    <label className="inline-check"><input type="checkbox" checked={form.enabled} onChange={e=>setForm({...form,enabled:e.target.checked})}/> AI is on</label></div>

   {envProviders.map(p=><div key={p.id} className="ai-provider env"><div className="ai-provider-head"><b>{p.label}</b><span className="badge draft">set by the server</span></div>
    <p className="muted">{p.models.length} model{p.models.length===1?'':'s'}: {p.models.map(m=>m.label||m.id).join(', ')||'none listed'}. This provider comes from the server's environment and is changed there.</p></div>)}

   {form.providers.map((p,i)=><div key={p.id||'new'+i} className="ai-provider">
    <div className="ai-provider-head"><b>{p.label||'New service'}</b><span className="spacer"/><button type="button" className="icon-btn" title="Remove this service" aria-label="Remove this service" onClick={()=>removeProvider(i)}><Trash2 size={16}/></button></div>
    <div className="form-grid">
     <label>Name<input value={p.label} maxLength={60} onChange={e=>setProvider(i,{label:e.target.value})}/></label>
     <label>Type<select value={p.kind} onChange={e=>setProvider(i,{kind:e.target.value})}><option value="anthropic">Anthropic (Claude)</option><option value="openai">OpenAI-compatible (OpenAI, Gemini, Ollama, others)</option></select></label>
     <label>Address{p.kind==='anthropic'?' (leave empty for Anthropic)':''}<input value={p.baseUrl} placeholder={p.kind==='openai'?'https://…/v1':''} onChange={e=>setProvider(i,{baseUrl:e.target.value})}/></label>
     <label><KeyRound size={13}/> API key{p.keySet&&!p.clearKey?' (saved \u2014 leave empty to keep it)':''}<input type="password" autoComplete="new-password" value={p.apiKey} placeholder={p.keySet?'••••••••••••':p.kind==='openai'?'Not needed for a local model':'Paste the key'} onChange={e=>setProvider(i,{apiKey:e.target.value,clearKey:false})}/></label>
    </div>
    {p.keyBroken&&<p className="warning" role="status">A key is saved for this provider but the server cannot read it. That happens when <code>AI_SETTINGS_KEY</code> changes, or when it was never set and the server restarted. Set <code>AI_SETTINGS_KEY</code> on the server, then paste the key again here.</p>}
    {p.keySet&&<label className="inline-check"><input type="checkbox" checked={p.clearKey} onChange={e=>setProvider(i,{clearKey:e.target.checked,apiKey:''})}/> Remove the saved key</label>}
    <label>Models <small className="muted">one per line: <code>model-id | Label | max output tokens</code> (label and tokens optional). Check names against the provider's own documentation.</small>
     <textarea rows={Math.max(3,p.models.split('\n').length+1)} value={p.models} onChange={e=>setProvider(i,{models:e.target.value})} spellCheck={false}/></label>
   </div>)}

   <div className="ai-row"><label>Add a service
    <select value="" onChange={e=>{addProvider(e.target.value);e.target.value=''}}><option value="">Choose…</option>{PRESETS.map(p=><option key={p.name} value={p.name}>{p.name}</option>)}</select></label></div>

   <div className="form-grid">
    <label>Default model<select value={form.defaultModel} onChange={e=>setForm({...form,defaultModel:e.target.value})}><option value="">First available</option>{modelOptions.map(m=><option key={m.ref} value={m.ref}>{m.label} · {m.provider}</option>)}</select></label>
    <label>Backup model <small className="muted">used if the first is down</small><select value={form.fallbackModel} onChange={e=>setForm({...form,fallbackModel:e.target.value})}><option value="">None</option>{modelOptions.map(m=><option key={m.ref} value={m.ref}>{m.label} · {m.provider}</option>)}</select></label>
    <label>Requests per person per hour<input type="number" min={1} max={1000} value={form.perHour} onChange={e=>setForm({...form,perHour:e.target.value})}/></label>
    <label>Monthly budget in tokens <small className="muted">0 = no cap</small><input type="number" min={0} value={form.monthlyTokens} onChange={e=>setForm({...form,monthlyTokens:e.target.value})}/></label>
   </div>
   <p className="muted"><ShieldCheck size={13}/> The backup model is never used for a project that is pinned to one model. Anything sent to a service leaves your server: choose a local model if documents must stay in-house.</p>
   <div className="ai-row"><span className="spacer"/><button className="btn primary" type="submit" disabled={saving}>{saving?<Loader2 size={14} className="spin"/>:<Check size={14}/>} Save settings</button></div>
  </form>

  <section className="panel pad ai-settings">
   <div className="section-head"><div><h2>Test a connection</h2><p className="muted">Sends one tiny request to check the key and model name. Save your changes first.</p></div></div>
   <div className="ai-row"><select value={testModel} onChange={e=>setTestModel(e.target.value)} aria-label="Model to test">{modelOptions.map(m=><option key={m.ref} value={m.ref}>{m.label} · {m.provider}</option>)}</select>
    <button className="btn secondary" disabled={testing||!testModel} onClick={runTest}>{testing?<Loader2 size={14} className="spin"/>:null} Test</button>
    {testResult&&(testResult.ok?<span className="ai-ok"><Check size={14}/> Working ({testResult.ms} ms)</span>:<span className="ai-bad">{testResult.error}</span>)}</div>
   {!modelOptions.length&&<p className="muted">No models yet. Add a service with a key and at least one model above.</p>}
  </section>

  <section className="panel pad ai-settings">
   <div className="section-head"><div><h2>Usage this month</h2><p className="muted">Counted in tokens (the units AI services bill by). Costs depend on each service's own prices.</p></div></div>
   <p><b>{num(u.used)}</b> tokens used{cap?<> of {num(cap)} ({pct}%)</>:<> · no monthly cap</>}</p>
   {cap>0&&<div className="ai-meter" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><span style={{width:pct+'%'}} className={pct>=90?'hot':''}/></div>}
   <div className="two-col">
    <div><h4>By person</h4>{u.byUser.length?<table><thead><tr><th>Person</th><th>Requests</th><th>Tokens</th></tr></thead><tbody>{u.byUser.map((r,i)=><tr key={i}><td>{r.name}</td><td>{num(r.requests)}</td><td>{num(r.input+r.output)}</td></tr>)}</tbody></table>:<p className="muted">No requests yet this month.</p>}</div>
    <div><h4>By model</h4>{u.byModel.length?<table><thead><tr><th>Model</th><th>Requests</th><th>Tokens</th></tr></thead><tbody>{u.byModel.map((r,i)=><tr key={i}><td>{r.model}</td><td>{num(r.requests)}</td><td>{num(r.input+r.output)}</td></tr>)}</tbody></table>:<p className="muted">Nothing yet.</p>}</div>
   </div>
  </section>

  <section className="panel pad ai-settings">
   <div className="section-head"><div><h2>Projects</h2><p className="muted">Turn AI off for a project, or pin it to one model, for example a local model for sensitive work. A pinned project's documents are only ever sent to that model.</p></div></div>
   <div className="table-scroll"><table><thead><tr><th>Project</th><th>AI</th><th>Model</th></tr></thead><tbody>
    {data.projects.map(p=><tr key={p.id}><td><b>{p.name}</b></td>
     <td><label className="inline-check"><input type="checkbox" checked={p.enabled} onChange={e=>setProject(p,{enabled:e.target.checked})}/> {p.enabled?'On':'Off'}</label></td>
     <td><select value={p.model||''} disabled={!p.enabled} onChange={e=>setProject(p,{model:e.target.value||null})} aria-label={'Model for '+p.name}><option value="">Anyone's choice</option>{modelOptions.map(m=><option key={m.ref} value={m.ref}>Pinned: {m.label}</option>)}</select></td></tr>)}
   </tbody></table></div>
  </section>
 </>;
}
