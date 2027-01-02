import {z} from 'zod';
import {uid,now,fail} from './store.mjs';

// Tables for: "seen by" view receipts, and member-to-member chat (DMs + group rooms).
export function installCollab(store){
 store.db.exec(`CREATE TABLE IF NOT EXISTS views(user_id TEXT REFERENCES users(id),project_id TEXT NOT NULL,artifact_id TEXT NOT NULL DEFAULT '',first_seen TEXT NOT NULL,last_seen TEXT NOT NULL,count INTEGER NOT NULL DEFAULT 1,PRIMARY KEY(user_id,project_id,artifact_id));
CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY,kind TEXT NOT NULL,title TEXT,created_by TEXT REFERENCES users(id),created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS conversation_members(conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,user_id TEXT REFERENCES users(id),PRIMARY KEY(conversation_id,user_id));
CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY,conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,sender_id TEXT REFERENCES users(id),body TEXT NOT NULL,created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS message_reads(conversation_id TEXT,user_id TEXT,last_read TEXT NOT NULL,PRIMARY KEY(conversation_id,user_id));
CREATE INDEX IF NOT EXISTS messages_convo ON messages(conversation_id,created);
CREATE INDEX IF NOT EXISTS views_target ON views(project_id,artifact_id);`);
}

// ---------- Seen-by (view receipts) ----------
// Records one row per (viewer, target); artifact_id='' means a project-level view.
function record(store,user,projectId,artifactId){
 const existing=store.get('SELECT count FROM views WHERE user_id=? AND project_id=? AND artifact_id=?',user.id,projectId,artifactId);
 if(existing){store.run('UPDATE views SET last_seen=?,count=count+1 WHERE user_id=? AND project_id=? AND artifact_id=?',now(),user.id,projectId,artifactId);return {firstTime:false}}
 store.run('INSERT INTO views VALUES(?,?,?,?,?,1)',user.id,projectId,artifactId,now(),now());return {firstTime:true};
}
export function recordProjectView(store,user,projectId){store.access(user,projectId);return record(store,user,projectId,'')}
export function recordArtifactView(store,user,artifactId){
 const a=store.artifact(user,artifactId); // access-checked (throws 403/404 otherwise)
 if(a.created_by===user.id)return {firstTime:false,self:true}; // don't record the author viewing their own work
 const r=record(store,user,a.project_id,artifactId);
 if(r.firstTime){ // notify the author the first time each person opens it
  store.run('INSERT INTO notifications VALUES(?,?,?,?,?,?,?,NULL)',uid(),a.created_by,a.project_id,artifactId,null,a.title+' · Viewed by '+user.name,now());
 }
 return r;
}
export function seenBy(store,projectId,artifactId=''){
 return store.all('SELECT u.name,u.role,v.first_seen,v.last_seen,v.count FROM views v JOIN users u ON u.id=v.user_id WHERE v.project_id=? AND v.artifact_id=? ORDER BY v.last_seen DESC',projectId,artifactId);
}

// ---------- Member-to-member chat ----------
const msgText=z.string().trim().min(1).max(4000);
export function directory(store,user){return store.all('SELECT id,name,role FROM users WHERE active=1 AND id!=? ORDER BY name',user.id)}

function convoAccess(store,user,id){
 const c=store.get('SELECT * FROM conversations WHERE id=?',id);if(!c)fail(404,'Conversation not found');
 if(!store.get('SELECT 1 FROM conversation_members WHERE conversation_id=? AND user_id=?',id,user.id))fail(403,'You are not in this conversation');
 return c;
}
function decorate(store,user,c){
 const members=store.all('SELECT u.id,u.name,u.role FROM conversation_members m JOIN users u ON u.id=m.user_id WHERE m.conversation_id=? ORDER BY u.name',c.id);
 const last=store.get('SELECT m.body,m.created,u.name sender FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.conversation_id=? ORDER BY m.created DESC LIMIT 1',c.id);
 const read=store.get('SELECT last_read FROM message_reads WHERE conversation_id=? AND user_id=?',c.id,user.id);
 const unread=store.get('SELECT count(*) n FROM messages WHERE conversation_id=? AND created>? AND sender_id!=?',c.id,read?.last_read||'',user.id).n;
 const title=c.kind==='dm'?(members.find(m=>m.id!==user.id)?.name||'Direct message'):c.title;
 return {id:c.id,kind:c.kind,title,members,lastMessage:last?last.sender+': '+last.body:null,lastAt:last?.created||c.created,unread};
}
export function conversations(store,user){
 return store.all('SELECT c.* FROM conversations c JOIN conversation_members m ON m.conversation_id=c.id WHERE m.user_id=?',user.id)
  .map(c=>decorate(store,user,c)).sort((a,b)=>(b.lastAt||'').localeCompare(a.lastAt||''));
}
export function conversation(store,user,id){return decorate(store,user,convoAccess(store,user,id))}
export function startConversation(store,user,input){
 const d=z.object({kind:z.enum(['dm','group']),userId:z.string().optional(),title:z.string().trim().max(100).optional(),members:z.array(z.string()).max(50).optional()}).parse(input);
 if(d.kind==='dm'){
  const other=d.userId;if(!other||other===user.id)fail(400,'Pick a person to message');
  if(!store.get('SELECT 1 FROM users WHERE id=? AND active=1',other))fail(404,'User not found');
  const existing=store.get("SELECT c.id FROM conversations c WHERE c.kind='dm' AND (SELECT count(*) FROM conversation_members m WHERE m.conversation_id=c.id)=2 AND EXISTS(SELECT 1 FROM conversation_members WHERE conversation_id=c.id AND user_id=?) AND EXISTS(SELECT 1 FROM conversation_members WHERE conversation_id=c.id AND user_id=?)",user.id,other);
  if(existing)return conversation(store,user,existing.id);
  return store.tx(()=>{const id=uid();store.run('INSERT INTO conversations VALUES(?,?,?,?,?)',id,'dm',null,user.id,now());store.run('INSERT INTO conversation_members VALUES(?,?)',id,user.id);store.run('INSERT INTO conversation_members VALUES(?,?)',id,other);return conversation(store,user,id)});
 }
 const title=z.string().trim().min(1).max(100).parse(d.title);
 const members=new Set([user.id,...(d.members||[])]);
 for(const m of members)if(!store.get('SELECT 1 FROM users WHERE id=? AND active=1',m))fail(400,'Invalid member in the group');
 if(members.size<2)fail(400,'Add at least one other member');
 return store.tx(()=>{const id=uid();store.run('INSERT INTO conversations VALUES(?,?,?,?,?)',id,'group',title,user.id,now());for(const m of members)store.run('INSERT INTO conversation_members VALUES(?,?)',id,m);return conversation(store,user,id)});
}
// Only the most recent 500 messages are returned, so a long-running room does not grow every poll.
export function messages(store,user,id){convoAccess(store,user,id);return store.all('SELECT * FROM (SELECT m.id,m.sender_id,m.body,m.created,u.name sender FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.conversation_id=? ORDER BY m.created DESC LIMIT 500) ORDER BY created',id)}
export function sendMessage(store,user,id,body){
 convoAccess(store,user,id);body=msgText.parse(body);
 return store.tx(()=>{const mid=uid();const t=now();store.run('INSERT INTO messages VALUES(?,?,?,?,?)',mid,id,user.id,body,t);
  store.run('INSERT INTO message_reads(conversation_id,user_id,last_read) VALUES(?,?,?) ON CONFLICT(conversation_id,user_id) DO UPDATE SET last_read=excluded.last_read',id,user.id,t);
  return store.get('SELECT m.id,m.sender_id,m.body,m.created,u.name sender FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.id=?',mid)});
}
export function markRead(store,user,id){convoAccess(store,user,id);store.run('INSERT INTO message_reads(conversation_id,user_id,last_read) VALUES(?,?,?) ON CONFLICT(conversation_id,user_id) DO UPDATE SET last_read=excluded.last_read',id,user.id,now())}
export function unreadTotal(store,user){return conversations(store,user).reduce((n,c)=>n+c.unread,0)}
