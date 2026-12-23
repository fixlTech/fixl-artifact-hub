import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../server/store.mjs';
import {createApp} from '../server/index.mjs';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
let store,server,base,mgr,harish,narendra,deepak;
const content={type:'text',source:'Scratch content for trash tests'};
before(async()=>{store=new Store(':memory:');server=createApp(store,{allowEmployeePublish:true}).listen(0,'127.0.0.1');await new Promise(r=>server.on('listening',r));base='http://127.0.0.1:'+server.address().port;mgr=await login('arjun');harish=await login('harish');narendra=await login('narendra');deepak=await login('deepak')});
after(async()=>{await new Promise(r=>server.close(r));store.close()});
async function login(name){const r=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:name+'@fixl.test',password:'FixlDemo!2026'})});assert.equal(r.status,200);return {cookie:r.headers.get('set-cookie').split(';')[0],user:await r.json()}}
async function req(path,who,method='GET',body){const r=await fetch(base+'/api'+path,{method,headers:{...(who?{Cookie:who.cookie}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,data:await r.json()}}

test('an existing database gains the soft-delete columns without losing data',()=>{
 const dir=mkdtempSync(join(tmpdir(),'fixl-del-'));const file=join(dir,'legacy.sqlite');
 let s=new Store(file);s.close();
 // Simulate a database created before soft delete existed (production is exactly this).
 const old=new DatabaseSync(file);old.exec('ALTER TABLE projects DROP COLUMN deleted; ALTER TABLE artifacts DROP COLUMN deleted; ALTER TABLE versions DROP COLUMN deleted;');old.close();
 s=new Store(file);
 for(const t of ['projects','artifacts','versions'])assert(s.all('PRAGMA table_info('+t+')').some(c=>c.name==='deleted'),t+' gained the column');
 const emp=s.publicUser(s.get("SELECT * FROM users WHERE id='harish'"));
 assert.equal(s.detail(emp,'hephestia-tracker').published.content.rows[0].feature,'Cinema Studio','existing data intact');
 const boss=s.publicUser(s.get("SELECT * FROM users WHERE id='manager'"));
 s.deleteArtifact(boss,'hephestia-tracker');
 assert.equal(s.artifactList(emp).some(a=>a.id==='hephestia-tracker'),false,'soft delete works on the upgraded database');
 s.undelete(boss,'artifact','hephestia-tracker');
 assert.equal(s.artifactList(emp).some(a=>a.id==='hephestia-tracker'),true);
 s.close();rmSync(dir,{recursive:true,force:true});
});

test('seen-by records who opened a doc, notifies the author once, and hides self-views',async()=>{
 const art='hephestia-tracker'; // published, authored by Harish, Harish is the only member
 // The author opening their own work is not a "view".
 assert.equal((await req('/artifacts/'+art+'/seen',harish,'POST',{})).data.self,true);
 assert.deepEqual((await req('/artifacts/'+art,harish)).data.seenBy,[]);
 // A manager opening it is recorded, and the author is notified the first time.
 assert.equal((await req('/artifacts/'+art+'/seen',mgr,'POST',{})).data.firstTime,true);
 const seen=(await req('/artifacts/'+art,harish)).data.seenBy;
 assert.equal(seen.length,1);assert.equal(seen[0].name,'Arjun');assert.equal(seen[0].count,1);
 const notes=(await req('/notifications',harish)).data.filter(n=>/Viewed by Arjun/.test(n.message));
 assert.equal(notes.length,1,'author is notified on the first view');
 // Opening again bumps the count but does not notify again.
 assert.equal((await req('/artifacts/'+art+'/seen',mgr,'POST',{})).data.firstTime,false);
 assert.equal((await req('/artifacts/'+art,harish)).data.seenBy[0].count,2);
 assert.equal((await req('/notifications',harish)).data.filter(n=>/Viewed by Arjun/.test(n.message)).length,1);
 // Everyone with access sees the same list; someone without access cannot view or record.
 assert.equal((await req('/artifacts/'+art,mgr)).data.seenBy[0].name,'Arjun');
 assert.equal((await req('/artifacts/'+art+'/seen',narendra,'POST',{})).status,403);
 // Project-level views are tracked too.
 assert.equal((await req('/projects/hephestia/seen',mgr,'POST',{})).data.firstTime,true);
 assert.equal((await req('/projects/hephestia',mgr)).data.seenBy.some(s=>s.name==='Arjun'),true);
});

test('chat: direct messages are de-duplicated, private to members, and track unread',async()=>{
 assert.equal((await req('/directory',harish)).data.some(u=>u.id==='harish'),false,'directory excludes yourself');
 const made=await req('/conversations',harish,'POST',{kind:'dm',userId:'narendra'});
 assert.equal(made.status,201);const dm=made.data.id;
 assert.equal((await req('/conversations',harish,'POST',{kind:'dm',userId:'narendra'})).data.id,dm,'same pair reuses one conversation');
 assert.equal((await req('/conversations/'+dm+'/messages',harish,'POST',{body:'Hi Narendra'})).status,201);
 // The recipient sees it with an unread badge; reading clears it.
 const inbox=(await req('/conversations',narendra)).data.find(c=>c.id===dm);
 assert.equal(inbox.unread,1);assert.equal(inbox.title,'Harish');
 assert.equal((await req('/conversations/'+dm+'/messages',narendra)).data[0].body,'Hi Narendra');
 await req('/conversations/'+dm+'/read',narendra,'POST',{});
 assert.equal((await req('/conversations',narendra)).data.find(c=>c.id===dm).unread,0);
 // The sender's own message is not unread for them, and outsiders are locked out.
 assert.equal((await req('/conversations',harish)).data.find(c=>c.id===dm).unread,0);
 assert.equal((await req('/conversations/'+dm+'/messages',deepak)).status,403);
 assert.equal((await req('/conversations',deepak)).data.some(c=>c.id===dm),false);
 assert.equal((await req('/conversations/'+dm+'/messages',harish,'POST',{body:'   '})).status,400);
});

test('chat: group rooms include every member',async()=>{
 const g=await req('/conversations',harish,'POST',{kind:'group',title:'DSR team',members:['narendra','deepak']});
 assert.equal(g.status,201);assert.equal(g.data.kind,'group');assert.equal(g.data.title,'DSR team');
 assert.equal(g.data.members.length,3);
 await req('/conversations/'+g.data.id+'/messages',narendra,'POST',{body:'Standup at 10'});
 for(const who of [harish,deepak])assert.equal((await req('/conversations',who)).data.find(c=>c.id===g.data.id).unread,1);
 assert.equal((await req('/conversations',harish,'POST',{kind:'group',title:'Just me',members:[]})).status,400);
});

test('trash: soft delete hides items everywhere and restore brings them back',async()=>{
 const art='hephestia-tracker';
 assert.equal((await req('/artifacts/'+art,harish,'DELETE')).status,403,'employees cannot delete');
 assert.equal((await req('/trash',harish)).status,403);
 // Deleting the published version is refused; a non-published version can go.
 const detail=(await req('/artifacts/'+art,mgr)).data;
 assert.equal((await req('/artifacts/'+art+'/versions/'+detail.published.id,mgr,'DELETE')).status,409);
 const other=detail.versions.find(v=>v.id!==detail.published.id);
 assert.equal((await req('/artifacts/'+art+'/versions/'+other.id,mgr,'DELETE')).status,200);
 assert.equal((await req('/artifacts/'+art,mgr)).data.versions.some(v=>v.id===other.id),false);
 assert.equal((await req('/artifacts/'+art+'/versions/'+other.id,mgr)).status,404);
 // Delete the artifact itself: gone from detail and from every list.
 assert.equal((await req('/artifacts/'+art,mgr,'DELETE')).status,200);
 assert.equal((await req('/artifacts/'+art,mgr)).status,404);
 assert.equal((await req('/artifacts',harish)).data.some(a=>a.id===art),false);
 assert.equal((await req('/trash',mgr)).data.artifacts.some(a=>a.id===art),true);
 assert.equal((await req('/trash/artifact/'+art+'/restore',mgr,'POST',{})).status,200);
 assert.equal((await req('/artifacts/'+art,mgr)).status,200);
 assert.equal((await req('/trash/artifact/'+art+'/restore',mgr,'POST',{})).status,409,'already restored');
 // Restoring the version works too.
 assert.equal((await req('/trash/version/'+other.id+'/restore',mgr,'POST',{})).status,200);
 assert.equal((await req('/artifacts/'+art,mgr)).data.versions.some(v=>v.id===other.id),true);
});

test('trash: deleting a project hides it and its artifacts, restore returns both',async()=>{
 assert.equal((await req('/projects/hephestia',mgr,'DELETE')).status,200);
 assert.equal((await req('/projects/hephestia',mgr)).status,404);
 assert.equal((await req('/projects',harish)).data.some(p=>p.id==='hephestia'),false);
 assert.equal((await req('/artifacts',harish)).data.some(a=>a.project_id==='hephestia'),false);
 assert.equal((await req('/artifacts/hephestia-tracker',harish)).status,404,'artifact follows its project');
 assert.equal((await req('/trash',mgr)).data.projects.some(p=>p.id==='hephestia'),true);
 assert.equal((await req('/trash/project/hephestia/restore',mgr,'POST',{})).status,200);
 assert.equal((await req('/projects',harish)).data.some(p=>p.id==='hephestia'),true);
 assert.equal((await req('/artifacts/hephestia-tracker',harish)).status,200);
});

test('trash: permanent delete is manager-only and requires the item to be in the trash first',async()=>{
 const made=(await req('/artifacts',harish,'POST',{projectId:'hephestia',title:'Scratch doc',content})).data;
 const aid=made.artifact.id,vid=made.version.id;
 assert.equal((await req('/trash/artifact/'+aid,mgr,'DELETE')).status,409,'still live — must go to the trash first');
 assert.equal((await req('/artifacts/'+aid,mgr,'DELETE')).status,200);
 assert.equal((await req('/trash/artifact/'+aid,harish,'DELETE')).status,403,'employees cannot delete permanently');
 assert.equal((await req('/trash/artifact/'+aid,mgr,'DELETE')).status,200);
 assert.equal((await req('/trash',mgr)).data.artifacts.some(a=>a.id===aid),false,'no longer in the trash');
 assert.equal((await req('/artifacts/'+aid,mgr)).status,404);
 assert.equal((await req('/trash/artifact/'+aid+'/restore',mgr,'POST',{})).status,404,'nothing left to restore');
 assert.equal(store.get('SELECT count(*) c FROM versions WHERE id=?',vid).c,0,'its versions went with it');
});

test('trash: purging a project destroys everything inside it',async()=>{
 const pid=(await req('/projects',mgr,'POST',{name:'Scratch project',description:'',context:[],members:['harish']})).data.id;
 const aid=(await req('/artifacts',harish,'POST',{projectId:pid,title:'Inside',content})).data.artifact.id;
 assert.equal((await req('/trash/project/'+pid,mgr,'DELETE')).status,409);
 assert.equal((await req('/projects/'+pid,mgr,'DELETE')).status,200);
 assert.equal((await req('/trash/project/'+pid,mgr,'DELETE')).status,200);
 assert.equal(store.get('SELECT count(*) c FROM projects WHERE id=?',pid).c,0);
 assert.equal(store.get('SELECT count(*) c FROM artifacts WHERE id=?',aid).c,0,'artifacts inside are gone');
 assert.equal(store.get('SELECT count(*) c FROM versions WHERE artifact_id=?',aid).c,0,'their versions too');
 assert.equal(store.get('SELECT count(*) c FROM members WHERE project_id=?',pid).c,0,'and its memberships');
});

test('trash: empty trash clears every remaining item',async()=>{
 const aid=(await req('/artifacts',harish,'POST',{projectId:'hephestia',title:'Temp',content})).data.artifact.id;
 await req('/artifacts/'+aid,mgr,'DELETE');
 assert((await req('/trash',mgr)).data.artifacts.length>0);
 assert.equal((await req('/trash',harish,'DELETE')).status,403,'employees cannot empty the trash');
 const r=await req('/trash',mgr,'DELETE');
 assert.equal(r.status,200);assert(r.data.purged>=1);
 const after=(await req('/trash',mgr)).data;
 assert.equal(after.projects.length+after.artifacts.length+after.versions.length,0);
 assert.equal((await req('/artifacts/hephestia-tracker',harish)).status,200,'live items are untouched');
});

test('deleting a user is allowed only for an account that has created nothing, never yourself or the last manager',async()=>{
 // An employee cannot delete anyone.
 assert.equal((await req('/users/'+narendra.user.id,harish,'DELETE')).status,403);
 // A manager cannot delete their own account.
 assert.equal((await req('/users/'+mgr.user.id,mgr,'DELETE')).status,400);
 // An account that authored documents keeps its history; deactivate it instead.
 const owns=await req('/users/'+harish.user.id,mgr,'DELETE');
 assert.equal(owns.status,409);
 assert.match(owns.data.error,/created documents/);
 // A freshly created account owns nothing, so it can be removed outright.
 const made=await req('/users',mgr,'POST',{name:'Spare',email:'spare@example.com',password:'a-long-enough-password',role:'manager'});
 assert.equal(made.status,201);
 assert.equal((await req('/users/'+made.data.id,mgr,'DELETE')).status,200);
 assert.ok(!(await req('/users',mgr)).data.some(u=>u.id===made.data.id),'the account is gone from the directory');
 // Removing it must not have taken the last manager with it.
 assert.ok((await req('/users',mgr)).data.some(u=>u.role==='manager'&&u.active));
 assert.equal((await req('/users/'+made.data.id,mgr,'DELETE')).status,404);
});

test('deleting a user also clears the OAuth tokens hanging off their connector grants',async()=>{
 // A real manager had set up the Claude connector, so their grant had access and
 // refresh rows pointing at it. Those references are NO ACTION, so deleting the
 // user failed on a foreign key until the children were cleared first.
 const made=await req('/users',mgr,'POST',{name:'Connector User',email:'connector@example.com',password:'a-long-enough-password',role:'employee'});
 assert.equal(made.status,201);
 const now=Date.now(),later=now+3600000;
 store.run('INSERT INTO oauth_clients(id,metadata) VALUES(?,?)','client-1',JSON.stringify({client_name:'Claude'}));
 store.run('INSERT INTO oauth_grants(id,client_id,user_id,created,expires,revoked,resource) VALUES(?,?,?,?,?,0,?)','grant-1','client-1',made.data.id,new Date(now).toISOString(),later,'https://example.test/mcp');
 store.run('INSERT INTO oauth_access(hash,grant_id,expires) VALUES(?,?,?)','hash-a','grant-1',later);
 store.run('INSERT INTO oauth_refresh(hash,grant_id,expires,used) VALUES(?,?,?,0)','hash-r','grant-1',later);

 assert.equal((await req('/users/'+made.data.id,mgr,'DELETE')).status,200);
 assert.equal(store.get('SELECT count(*) n FROM oauth_grants WHERE user_id=?',made.data.id).n,0);
 assert.equal(store.get("SELECT count(*) n FROM oauth_access WHERE grant_id='grant-1'").n,0);
 assert.equal(store.get("SELECT count(*) n FROM oauth_refresh WHERE grant_id='grant-1'").n,0);
});
