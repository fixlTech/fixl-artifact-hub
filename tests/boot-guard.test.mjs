// Regression: a production database must boot with a normally created account at
// the reserved .test domain, while a genuinely demo-seeded database must not.
// The original guard matched any '%@fixl.test' address, so creating a manager
// through POST /api/users at that domain made production refuse to start.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../server/store.mjs';
import {spawn} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const ENTRY=resolve(import.meta.dirname,'..','server','index.mjs');
const BASE_ENV={DEMO_MODE:'false',HOST:'127.0.0.1',PORT:'0',
  ADMIN_EMAIL:'owner@example.com',ADMIN_PASSWORD:'a-long-admin-password',
  JWT_SECRET:'a'.repeat(64)};

// Start the real entry point and report whether it got as far as listening.
function boot(dbPath){
  return new Promise(done=>{
    const p=spawn(process.execPath,[ENTRY],{env:{...process.env,...BASE_ENV,DB_PATH:dbPath}});
    let out='';
    const finish=started=>{if(p.exitCode===null)p.kill();done({started,out})};
    p.stdout.on('data',d=>{out+=d;if(/listening|http:\/\//i.test(out))finish(true)});
    p.stderr.on('data',d=>{out+=d});
    p.on('exit',()=>finish(false));
    // Cold module loading alone can take 10s+ on a slow disk or a fresh CI cache; this only caps a hang.
    setTimeout(()=>finish(/listening|http:\/\//i.test(out)),60000).unref();
  });
}

test('production boots with a real account at the reserved .test domain, but refuses a demo-seeded database',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'fixl-boot-'));
  try{
    // A real production database: admin seeded from env, plus a manager created
    // the way POST /api/users creates one (a UUID primary key).
    const real=join(dir,'production.sqlite');
    let s=new Store(real,{demo:false,adminEmail:'owner@example.com',adminPassword:'a-long-admin-password'});
    const created=s.addUser({name:'Manager Two',email:'manager2@fixl.test',role:'manager',password:'another-long-password'});
    assert.equal(created.id.length,36,'a created account must get a UUID id');
    s.close();
    const ok=await boot(real);
    assert.equal(ok.started,true,'production must start despite the .test address:\n'+ok.out);

    // A demo-seeded database has fixed, short primary keys; that is the real signal.
    const demo=join(dir,'demo.sqlite');
    s=new Store(demo,{demo:true});
    assert.ok(s.get("SELECT id FROM users WHERE email LIKE '%@fixl.test' AND length(id)<>36 LIMIT 1"),'demo seed must use non-UUID ids');
    s.close();
    const bad=await boot(demo);
    assert.equal(bad.started,false,'a demo-seeded database must be refused');
    assert.match(bad.out,/Demo-seeded database detected/);
  } finally { rmSync(dir,{recursive:true,force:true}) }
});
