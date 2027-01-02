import {uid,now,fail,hashToken,secret} from './store.mjs';

// Public, revocable read-only links to a published artifact. The token is shown
// once at creation and only its hash is stored, so a database copy cannot be
// turned back into working links.
export function installShares(store){
 store.db.exec(`CREATE TABLE IF NOT EXISTS shares(id TEXT PRIMARY KEY,artifact_id TEXT NOT NULL REFERENCES artifacts(id),token_hash TEXT NOT NULL UNIQUE,created_by TEXT REFERENCES users(id),created TEXT NOT NULL,revoked INTEGER NOT NULL DEFAULT 0,expires TEXT);
CREATE INDEX IF NOT EXISTS shares_artifact ON shares(artifact_id);`);
}

// Sharing sends a document outside the app, so it is limited to a manager or the
// person who created the artifact - not to everyone who can merely read it.
export function gate(store,user,artifactId){
 const a=store.artifact(user,artifactId);
 if(user.role!=='manager'&&a.created_by!==user.id)fail(403,'Only a manager or the person who created this document can share it');
 return a;
}

export function create(store,user,artifactId,days){
 const a=gate(store,user,artifactId);
 if(!a.published_id)fail(409,'Publish a version before sharing. A public link only ever shows the published version.');
 const token=secret(),id=uid();
 const expires=days?new Date(Date.now()+days*86400000).toISOString():null;
 store.run('INSERT INTO shares(id,artifact_id,token_hash,created_by,created,revoked,expires) VALUES(?,?,?,?,?,0,?)',id,artifactId,hashToken(token),user.id,now(),expires);
 store.log(user,a.project_id,artifactId,'share_created','Public link created');
 return {id,token,created:now(),expires,revoked:0};
}

export const list=(store,user,artifactId)=>{
 gate(store,user,artifactId);
 return store.all('SELECT s.id,s.created,s.expires,s.revoked,u.name created_by FROM shares s LEFT JOIN users u ON u.id=s.created_by WHERE s.artifact_id=? ORDER BY s.created DESC',artifactId);
};

export function revoke(store,user,artifactId,shareId){
 gate(store,user,artifactId);
 const s=store.get('SELECT id FROM shares WHERE id=? AND artifact_id=?',shareId,artifactId);
 if(!s)fail(404,'Link not found');
 store.run('UPDATE shares SET revoked=1 WHERE id=?',shareId);
 return {ok:true};
}

// Public lookup. Deliberately narrow: the published version only, never a draft,
// and only the fields a reader needs - no author address, no project internals.
export function resolve(store,token){
 if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))fail(404,'This link is not valid');
 const s=store.get('SELECT * FROM shares WHERE token_hash=?',hashToken(token));
 if(!s||s.revoked)fail(404,'This link is no longer active');
 if(s.expires&&Date.parse(s.expires)<Date.now())fail(404,'This link has expired');
 const a=store.get('SELECT a.*,p.name project_name,p.deleted pdel FROM artifacts a JOIN projects p ON p.id=a.project_id WHERE a.id=?',s.artifact_id);
 if(!a||a.deleted||a.pdel||!a.published_id)fail(404,'This document is no longer available');
 const v=store.get('SELECT id,number,content,updated,deleted FROM versions WHERE id=?',a.published_id);
 if(!v||v.deleted)fail(404,'This document is no longer available');
 return {title:a.title,project:a.project_name,type:a.type,number:v.number,updated:v.updated,content:JSON.parse(v.content)};
}
