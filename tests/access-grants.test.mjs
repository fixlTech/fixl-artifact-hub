// Sharing one document with named people at a chosen access level (view / edit / modify / delete).
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../server/store.mjs';
import {createApp} from '../server/index.mjs';

let store,server,base,mgr,project,doc,other,creator,viewer,editor,modifier,deleter;
const PASSWORD='a-long-password-1';
before(async()=>{
 store=new Store(':memory:');
 server=createApp(store,{ai:{apiKey:'test-key-never-used',perHour:0}}).listen(0,'127.0.0.1');
 await new Promise(r=>server.on('listening',r));base='http://127.0.0.1:'+server.address().port;
 mgr=await login('arjun@fixl.test','FixlDemo!2026');
 // Four people who are NOT in the project, plus one who created the document and is.
 const ids={};
 for(const n of ['viewer','editor','modifier','deleter','creator'])ids[n]=(await req('/users',mgr,'POST',{name:n[0].toUpperCase()+n.slice(1),email:n+'@example.com',password:PASSWORD,role:'employee'})).data.id;
 project=(await req('/projects',mgr,'POST',{name:'Private project',description:'',members:[ids.creator]})).data;
 viewer=await login('viewer@example.com');editor=await login('editor@example.com');modifier=await login('modifier@example.com');deleter=await login('deleter@example.com');creator=await login('creator@example.com');
 doc=await publish('Shared doc','<p>shared</p>');
 other=await publish('Not shared','<p>secret</p>');
});
after(async()=>{await new Promise(r=>server.close(r));store.close()});
async function login(email,password=PASSWORD){const r=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});assert.equal(r.status,200,email);return {cookie:r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ')}}
async function req(path,who,method='GET',body){const r=await fetch(base+'/api'+path,{method,headers:{...(who?{Cookie:who.cookie}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});let data=null;try{data=await r.json()}catch{}return {status:r.status,data}}
async function publish(title,source){
 const made=(await req('/artifacts',mgr,'POST',{projectId:project.id,title,content:{type:'html',source}})).data;
 assert.equal((await req(`/artifacts/${made.artifact.id}/versions/${made.version.id}/publish`,mgr,'POST')).status,200);
 return made.artifact.id;
}
const share=(who,email,level,id=doc)=>req(`/artifacts/${id}/access`,who,'PUT',{email,level});
const content=source=>({type:'html',source});
async function publishedId(id){return (await req('/artifacts/'+id,mgr)).data.artifact.published_id}

test('a person with no grant and no project membership sees nothing',async()=>{
 assert.equal((await req('/artifacts/'+doc,viewer)).status,403);
 assert.deepEqual((await req('/artifacts',viewer)).data,[]);
});

test('view: opens that one document, read-only, and nothing else in the project',async()=>{
 const r=await share(mgr,'Viewer@Example.com','view');
 assert.equal(r.status,200);assert.equal(r.data.access,'view');
 const list=(await req('/artifacts',viewer)).data;
 assert.deepEqual(list.map(a=>a.id),[doc],'only the shared document is listed');
 assert.equal(list[0].shared_level,1);
 const d=await req('/artifacts/'+doc,viewer);
 assert.equal(d.status,200);assert.equal(d.data.grant,1);assert.equal(d.data.project.limited,true);
 assert.deepEqual(d.data.project.members,[],'project members are not exposed');
 assert.deepEqual(d.data.project.context,[],'project references are not exposed');
 assert.equal(d.data.project.permissions.editArtifact,false);
 assert.deepEqual(d.data.seenBy,[]);
 assert.equal(d.data.published.content.source,'<p>shared</p>');
 // Everything beyond the document stays closed.
 assert.equal((await req('/artifacts/'+other,viewer)).status,403);
 assert.equal((await req('/projects/'+project.id,viewer)).status,403);
 assert.equal((await req('/projects',viewer)).data.length,0);
 // And view cannot change anything.
 const pub=await publishedId(doc);
 assert.equal((await req(`/artifacts/${doc}/drafts`,viewer,'POST',{content:content('<p>x</p>'),baseVersionId:pub,summary:'s',evidence:[],origin:'manual'})).status,403);
 assert.equal((await req(`/artifacts/${doc}/versions/${pub}/comments`,viewer,'POST',{body:'hi'})).status,403);
 assert.equal((await req('/artifacts/'+doc,viewer,'DELETE')).status,403);
 assert.equal((await req(`/artifacts/${doc}/versions/${pub}/publish`,viewer,'POST')).status,403);
 assert.equal((await req(`/artifacts/${doc}/access`,viewer)).status,403,'a viewer cannot see or change who else has access');
});

test('the person is told, and the grant shows in the sharing list',async()=>{
 const note=(await req('/notifications',viewer)).data;
 assert.ok(JSON.stringify(note).includes('shared'),'a notification names the document');
 const list=(await req(`/artifacts/${doc}/access`,mgr)).data;
 assert.deepEqual(list.map(g=>[g.email,g.access]),[['viewer@example.com','view']]);
});

test('edit: can write drafts, comment and submit for review, but not publish',async()=>{
 assert.equal((await share(mgr,'editor@example.com','edit')).status,200);
 const pub=await publishedId(doc);
 const draft=await req(`/artifacts/${doc}/drafts`,editor,'POST',{content:content('<p>edited</p>'),baseVersionId:pub,summary:'my change',evidence:[],origin:'manual'});
 assert.equal(draft.status,201);
 const vid=draft.data.id;
 assert.equal((await req(`/artifacts/${doc}/versions/${vid}/comments`,editor,'POST',{body:'note'})).status,201);
 assert.equal((await req(`/artifacts/${doc}/versions/${vid}/submit`,editor,'POST')).status,200);
 assert.equal((await req(`/artifacts/${doc}/versions/${vid}/publish`,editor,'POST')).status,403,'publishing needs modify');
 assert.equal((await req('/artifacts/'+doc,editor,'DELETE')).status,403);
 assert.equal((await req('/artifacts/'+other,editor)).status,403);
 // A drafter's work stays private to them and managers until it is published.
 const seen=(await req('/artifacts/'+doc,viewer)).data.versions.map(v=>v.id);
 assert.ok(!seen.includes(vid),"the viewer cannot see the editor's draft");
 // The manager still approves it, as for any employee.
 assert.equal((await req(`/artifacts/${doc}/versions/${vid}/review`,mgr,'POST',{action:'approve',note:'ok'})).status,200);
 assert.equal((await req('/artifacts/'+doc,viewer)).data.published.content.source,'<p>edited</p>');
});

test('modify: can publish a draft directly',async()=>{
 assert.equal((await share(mgr,'modifier@example.com','modify')).status,200);
 const pub=await publishedId(doc);
 const draft=(await req(`/artifacts/${doc}/drafts`,modifier,'POST',{content:content('<p>modified</p>'),baseVersionId:pub,summary:'direct',evidence:[],origin:'manual'})).data;
 assert.equal((await req(`/artifacts/${doc}/versions/${draft.id}/publish`,modifier,'POST')).status,200);
 assert.equal((await req('/artifacts/'+doc,viewer)).data.published.content.source,'<p>modified</p>');
 assert.equal((await req('/artifacts/'+doc,modifier,'DELETE')).status,403,'modify does not include delete');
});

test('delete: can move the document to the archive, and it disappears for everyone',async()=>{
 const d2=await publish('To be archived','<p>bye</p>');
 assert.equal((await share(mgr,'deleter@example.com','delete',d2)).status,200);
 assert.equal((await share(mgr,'viewer@example.com','view',d2)).status,200);
 assert.equal((await req('/artifacts/'+d2,viewer,'DELETE')).status,403);
 assert.equal((await req('/artifacts/'+d2,deleter,'DELETE')).status,200);
 assert.equal((await req('/artifacts/'+d2,viewer)).status,404);
 assert.ok(!(await req('/artifacts',deleter)).data.some(a=>a.id===d2));
 // Archived, not destroyed: a manager still has it.
 assert.ok((await req('/trash',mgr)).data.artifacts.some(a=>a.id===d2));
});

test('changing and removing access takes effect immediately',async()=>{
 assert.equal((await req('/artifacts/'+doc,editor)).status,200);
 const lower=await share(mgr,'editor@example.com','view');assert.equal(lower.data.access,'view');
 const pub=await publishedId(doc);
 assert.equal((await req(`/artifacts/${doc}/drafts`,editor,'POST',{content:content('<p>z</p>'),baseVersionId:pub,summary:'s',evidence:[],origin:'manual'})).status,403,'downgraded to view');
 const gone=await req(`/artifacts/${doc}/access/${(await req(`/artifacts/${doc}/access`,mgr)).data.find(g=>g.email==='editor@example.com').user_id}`,mgr,'DELETE');
 assert.equal(gone.status,200);
 assert.equal((await req('/artifacts/'+doc,editor)).status,403);
 assert.equal((await req(`/artifacts/${doc}/access/nobody`,mgr,'DELETE')).status,404);
});

test('who may share, and at which level',async()=>{
 // The employee who created a document can share it, but only as view or edit.
 const mine=(await req('/artifacts',creator,'POST',{projectId:project.id,title:'Creator doc',content:content('<p>c</p>')})).data.artifact.id;
 assert.equal((await share(creator,'viewer@example.com','view',mine)).status,200);
 assert.equal((await share(creator,'editor@example.com','edit',mine)).status,200);
 assert.equal((await share(creator,'modifier@example.com','modify',mine)).status,403);
 assert.equal((await share(creator,'deleter@example.com','delete',mine)).status,403);
 // A manager's modify/delete grants cannot be altered by the creator.
 await share(mgr,'deleter@example.com','delete',mine);
 assert.equal((await share(creator,'deleter@example.com','view',mine)).status,403);
 assert.equal((await req(`/artifacts/${mine}/access/${store.get('SELECT id FROM users WHERE email=?','deleter@example.com').id}`,creator,'DELETE')).status,403);
 // Someone who is merely a grantee, or has nothing, cannot share a document they did not create.
 assert.equal((await share(editor,'viewer@example.com','view',mine)).status,403);
});

test('input is checked: unknown people, managers, yourself, bad levels, bad emails',async()=>{
 const unknown=await share(mgr,'stranger@nowhere.test','view');
 assert.equal(unknown.status,404);assert.match(unknown.data.error,/No active account/);
 assert.equal(store.get('SELECT count(*) n FROM users WHERE email=?','stranger@nowhere.test').n,0,'no account is created or reserved');
 assert.equal((await share(mgr,'arjun@fixl.test','view')).status,400,'managers already see everything');
 assert.equal((await share(creator,'creator@example.com','view',doc)).status,403,'not the creator of this one');
 assert.equal((await share(mgr,'viewer@example.com','owner')).status,400);
 assert.equal((await share(mgr,'not-an-email','view')).status,400);
 assert.equal((await req(`/artifacts/${doc}/access`,mgr,'PUT',{})).status,400);
});

test('a deactivated account loses its access, and deleting the account cleans up the grant',async()=>{
 const id=store.get('SELECT id FROM users WHERE email=?','viewer@example.com').id;
 assert.equal((await req('/artifacts/'+doc,viewer)).status,200);
 store.run('UPDATE users SET active=0 WHERE id=?',id);
 assert.equal(store.grantLevel({id,role:'employee'},doc),0);
 store.run('UPDATE users SET active=1 WHERE id=?',id);
 // A throwaway account that was granted something can be deleted without tripping the foreign key.
 const tmp=(await req('/users',mgr,'POST',{name:'Temp',email:'temp@example.com',password:PASSWORD,role:'employee'})).data;
 await share(mgr,'temp@example.com','edit');
 assert.equal((await req('/users/'+tmp.id,mgr,'DELETE')).status,200);
 assert.equal(store.get('SELECT count(*) n FROM artifact_grants WHERE user_id=?',tmp.id).n,0);
});

test('permanently deleting a document removes its grants',async()=>{
 const d=await publish('Purge me','<p>p</p>');
 await share(mgr,'viewer@example.com','view',d);
 await req('/artifacts/'+d,mgr,'DELETE');
 assert.equal((await req('/trash/artifact/'+d,mgr,'DELETE')).status,200);
 assert.equal(store.get('SELECT count(*) n FROM artifact_grants WHERE artifact_id=?',d).n,0);
});

// ---------- Version history: naming and restoring ----------
test('version history: naming a version, who may do it, and that content is untouched',async()=>{
 const id=await publish('History doc','<p>one</p>');
 const pub=await publishedId(id);
 const draft=(await req(`/artifacts/${id}/drafts`,mgr,'POST',{content:content('<p>two</p>'),baseVersionId:pub,summary:'second',evidence:[],origin:'manual'})).data;
 await share(mgr,'viewer@example.com','view',id);await share(mgr,'editor@example.com','edit',id);await share(mgr,'modifier@example.com','modify',id);
 const patch=(who,vid,label)=>req(`/artifacts/${id}/versions/${vid}`,who,'PATCH',{label});
 const named=await patch(mgr,pub,'  Board approved  ');
 assert.equal(named.status,200);assert.equal(named.data.label,'Board approved');
 assert.equal(named.data.content.source,'<p>one</p>','naming never changes content');
 assert.equal((await req('/artifacts/'+id,viewer)).data.versions.find(v=>v.id===pub).label,'Board approved');
 assert.equal((await patch(viewer,pub,'mine')).status,403,'a viewer cannot name versions');
 assert.equal((await patch(editor,pub,'mine')).status,403,"an editor cannot name someone else's version");
 assert.equal((await patch(modifier,pub,'By modifier')).status,200,'modify access can');
 assert.equal((await patch(mgr,pub,'x'.repeat(81))).status,400);
 assert.equal((await patch(mgr,pub,'')).data.label,null,'an empty name clears it');
 assert.equal((await patch(mgr,draft.id,'Draft name')).status,200);
 // The author of a version can name their own.
 const mine=(await req(`/artifacts/${id}/drafts`,editor,'POST',{content:content('<p>e</p>'),baseVersionId:pub,summary:'e',evidence:[],origin:'manual'})).data;
 assert.equal((await patch(editor,mine.id,'My attempt')).status,200);
 assert.equal((await patch(viewer,mine.id,'nope')).status,403);
});

test('restoring an old version makes a new draft, for anyone who can edit',async()=>{
 const id=await publish('Restore doc','<p>v1</p>');
 const v1=await publishedId(id);
 const d=(await req(`/artifacts/${id}/drafts`,mgr,'POST',{content:content('<p>v2</p>'),baseVersionId:v1,summary:'v2',evidence:[],origin:'manual'})).data;
 assert.equal((await req(`/artifacts/${id}/versions/${d.id}/publish`,mgr,'POST')).status,200);
 await share(mgr,'viewer@example.com','view',id);await share(mgr,'editor@example.com','edit',id);
 assert.equal((await req(`/artifacts/${id}/versions/${v1}/restore`,viewer,'POST')).status,403,'view cannot restore');
 const r=await req(`/artifacts/${id}/versions/${v1}/restore`,editor,'POST');
 assert.equal(r.status,200);
 assert.equal(r.data.state,'draft');assert.equal(r.data.author_id,store.get('SELECT id FROM users WHERE email=?','editor@example.com').id);
 assert.equal(r.data.content.source,'<p>v1</p>');
 assert.equal((await req('/artifacts/'+id,mgr)).data.published.content.source,'<p>v2</p>','the current version is untouched until something is published');
 assert.equal((await req(`/artifacts/${id}/versions/${d.id}/restore`,editor,'POST')).status,200,'a published version can be restored too');
});

// The archive list is manager-only and both document lists hide archived documents, so a
// Delete grant used to let someone hide a document from everyone, themselves included, with no
// page left that showed it.
test('archiving is manager-only, and will not strand a submission awaiting review',async()=>{
 const id=await publish('Archive rules','<p>v1</p>');
 assert.equal((await share(mgr,'deleter@example.com','delete',id)).status,200);
 assert.equal((await req(`/artifacts/${id}/archive`,deleter,'POST')).status,403,'a Delete grant is not enough to archive');

 const d=(await req(`/artifacts/${id}/drafts`,mgr,'POST',{content:content('<p>v2</p>'),baseVersionId:await publishedId(id),summary:'v2',evidence:[],origin:'manual'})).data;
 assert.equal((await req(`/artifacts/${id}/versions/${d.id}/submit`,mgr,'POST')).status,200);
 const blocked=await req(`/artifacts/${id}/archive`,mgr,'POST');
 assert.equal(blocked.status,409,'archiving would have hidden the submission from every review list');
 assert.match(blocked.data.error,/waiting for review/);

 assert.equal((await req(`/artifacts/${id}/versions/${d.id}/recall`,mgr,'POST')).status,200);
 assert.equal((await req(`/artifacts/${id}/archive`,mgr,'POST')).status,200,'once the submission is settled it archives');
 assert.equal((await req(`/artifacts/${id}/unarchive`,mgr,'POST')).status,200);
});

// A grant is the fallback when the project check fails, and "project is in the trash"
// fails that check the same way "you are not a member" does.
test('a grant stops working once the project is in the trash',async()=>{
 const p=(await req('/projects',mgr,'POST',{name:'Doomed project',description:'',members:[]})).data;
 const made=(await req('/artifacts',mgr,'POST',{projectId:p.id,title:'Shared then trashed',content:content('<p>shared</p>')})).data;
 const id=made.artifact.id;
 assert.equal((await req(`/artifacts/${id}/versions/${made.version.id}/publish`,mgr,'POST')).status,200);
 for(const [who,level] of [['viewer','view'],['editor','edit'],['deleter','delete']])assert.equal((await share(mgr,who+'@example.com',level,id)).status,200);
 assert.equal((await req('/artifacts/'+id,viewer)).status,200,'the grant works while the project is live');
 const pub=await publishedId(id);

 assert.equal((await req('/projects/'+p.id,mgr,'DELETE')).status,200);

 assert.equal((await req('/artifacts/'+id,viewer)).status,404,'a trashed project must not stay readable through a grant');
 assert.equal((await req(`/artifacts/${id}/drafts`,editor,'POST',{content:content('<p>v2</p>'),baseVersionId:pub,summary:'v2',evidence:[],origin:'manual'})).status,404,'nor writable');
 assert.equal((await req('/artifacts/'+id,deleter,'DELETE')).status,403,'nor deletable');
 assert.equal((await req(`/artifacts/${id}/archive`,deleter,'POST')).status,403,'nor archivable');
 assert.ok(!((await req('/artifacts',viewer)).data||[]).some(a=>a.id===id),'and it is gone from "Shared with you"');

 assert.equal((await req(`/trash/project/${p.id}/restore`,mgr,'POST')).status,200);
 assert.equal((await req('/artifacts/'+id,viewer)).status,200,'restoring the project brings the shared access back');
});

// Last, because it uses up the manager's sharing quota for a minute.
test('sharing by email is rate limited',async()=>{
 let last;for(let i=0;i<40;i++)last=await share(mgr,'viewer@example.com','view');
 assert.equal(last.status,429);
});
