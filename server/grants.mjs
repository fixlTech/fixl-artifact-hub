import {z} from 'zod';
import {uid,now,fail} from './store.mjs';
import {gate} from './shares.mjs';

// Per-person access to one document, granted by email. This is separate from project
// membership on purpose: it lets someone open a single document without seeing the rest
// of the project (its other documents, repositories or members).
//
// Levels are cumulative - each one includes everything below it:
//   view    read the published version
//   edit    write drafts, comment, attach files, submit for manager review
//   modify  publish a draft directly, without waiting for review
//   delete  move the document to the archive (a manager can restore it)
export const LEVELS=Object.freeze({view:1,edit:2,modify:3,delete:4});
export const LEVEL_NAMES=Object.freeze(Object.fromEntries(Object.entries(LEVELS).map(([k,v])=>[v,k])));

export function installGrants(store){
 store.db.exec(`CREATE TABLE IF NOT EXISTS artifact_grants(artifact_id TEXT NOT NULL REFERENCES artifacts(id),user_id TEXT NOT NULL REFERENCES users(id),level INTEGER NOT NULL CHECK(level BETWEEN 1 AND 4),created_by TEXT,created TEXT NOT NULL,PRIMARY KEY(artifact_id,user_id));
CREATE INDEX IF NOT EXISTS grants_user ON artifact_grants(user_id);`);
}

// 0 when the user has no grant. Managers never need one.
// A grant is only worth anything while the document and its project are both out
// of the trash: callers fall back to this when the project check fails, so a
// trashed project must not keep handing access to the people it was shared with.
export function levelOf(store,user,artifactId){
 return store.get('SELECT g.level FROM artifact_grants g JOIN users u ON u.id=g.user_id JOIN artifacts a ON a.id=g.artifact_id JOIN projects p ON p.id=a.project_id WHERE g.artifact_id=? AND g.user_id=? AND u.active=1 AND a.deleted IS NULL AND p.deleted IS NULL',artifactId,user.id)?.level||0;
}

const body=z.object({email:z.string().trim().toLowerCase().max(254).email('Enter a valid email address'),level:z.enum(['view','edit','modify','delete'])});

export function list(store,user,artifactId){
 gate(store,user,artifactId);
 return store.all('SELECT g.user_id,u.name,u.email,g.level,g.created,c.name created_by FROM artifact_grants g JOIN users u ON u.id=g.user_id LEFT JOIN users c ON c.id=g.created_by WHERE g.artifact_id=? ORDER BY u.name',artifactId).map(r=>({...r,access:LEVEL_NAMES[r.level]}));
}

// Managers may grant any level. Anyone else who created the document may grant view or
// edit only: edit still ends in manager review, whereas modify and delete would let a
// non-manager hand out the power to skip review or remove the document.
function checkCap(store,user,a,level){
 if(user.role==='manager')return;
 if(level>=LEVELS.modify)fail(403,'Only a manager can give Modify or Delete access');
 if(level>=LEVELS.edit)store.requireProject(user,a.project_id,'editArtifact');
}

export function set(store,user,artifactId,input){
 const a=gate(store,user,artifactId);
 const {email,level:name}=body.parse(input||{}),level=LEVELS[name];
 checkCap(store,user,a,level);
 const target=store.get('SELECT id,name,email,role FROM users WHERE lower(email)=? AND active=1',email);
 // The person needs an account already. Granting to an address nobody has signed up with
 // would let whoever registers it first inherit the access, because sign-up does not
 // verify that the address belongs to them.
 if(!target)fail(404,'No active account uses that email. Ask a manager to add them first, then share again.');
 if(target.id===user.id)fail(400,'You already have access to this document');
 if(target.role==='manager')fail(400,'Managers already have full access to every document');
 const existing=store.get('SELECT level FROM artifact_grants WHERE artifact_id=? AND user_id=?',artifactId,target.id);
 if(existing&&existing.level>=LEVELS.modify&&user.role!=='manager')fail(403,'Only a manager can change Modify or Delete access');
 store.tx(()=>{
  store.run('INSERT INTO artifact_grants(artifact_id,user_id,level,created_by,created) VALUES(?,?,?,?,?) ON CONFLICT(artifact_id,user_id) DO UPDATE SET level=excluded.level,created_by=excluded.created_by',artifactId,target.id,level,user.id,now());
  store.log(user,a.project_id,artifactId,existing?'access_changed':'access_granted',target.email+' \u00b7 '+name);
  if(!existing||existing.level!==level)store.run('INSERT INTO notifications VALUES(?,?,?,?,?,?,?,NULL)',uid(),target.id,a.project_id,artifactId,a.published_id||null,user.name+' shared \u201c'+a.title+'\u201d with you ('+name+' access)',now());
 });
 return {user_id:target.id,name:target.name,email:target.email,level,access:name};
}

export function remove(store,user,artifactId,userId){
 const a=gate(store,user,artifactId);
 const g=store.get('SELECT u.email,g.level FROM artifact_grants g JOIN users u ON u.id=g.user_id WHERE g.artifact_id=? AND g.user_id=?',artifactId,userId);
 if(!g)fail(404,'That person does not have access');
 if(g.level>=LEVELS.modify&&user.role!=='manager')fail(403,'Only a manager can remove Modify or Delete access');
 store.tx(()=>{store.run('DELETE FROM artifact_grants WHERE artifact_id=? AND user_id=?',artifactId,userId);store.log(user,a.project_id,artifactId,'access_removed',g.email)});
 return {ok:true};
}
