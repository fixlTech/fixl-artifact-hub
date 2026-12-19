import {DatabaseSync} from 'node:sqlite';
import {existsSync,mkdirSync,chmodSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
const [, ,source,destination]=process.argv;
if(!source||!destination)throw Error('Usage: node scripts/backup.mjs path/to/live.sqlite path/to/new-backup.sqlite');
const from=resolve(source),to=resolve(destination);if(!existsSync(from))throw Error('Source database does not exist');if(existsSync(to))throw Error('Destination already exists; choose a fresh backup path');mkdirSync(dirname(to),{recursive:true});
const db=new DatabaseSync(from);try{db.prepare('VACUUM INTO ?').run(to)}finally{db.close()}
try{chmodSync(to,0o600)}catch{}const copy=new DatabaseSync(to,{readOnly:true});try{const result=copy.prepare('PRAGMA integrity_check').get();if(result.integrity_check!=='ok')throw Error('Backup integrity check failed');console.log('Consistent SQLite backup created and integrity checked:',to)}finally{copy.close()}
