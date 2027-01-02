import {test} from 'node:test';
import assert from 'node:assert/strict';
import {diffLines,diffStats,withContext} from '../src/lineDiff.js';

const kinds=rows=>rows.map(r=>r.type[0]+':'+r.text).join('|');

test('identical texts have no changes',()=>{
 const r=diffLines('a\nb\nc','a\nb\nc');
 assert.equal(diffStats(r).same,true);
 assert.deepEqual(r.map(x=>x.a),[1,2,3]);
});

test('an added, a removed and a changed line are reported in order',()=>{
 assert.equal(kinds(diffLines('a\nb\nc','a\nb\nc\nd')),'s:a|s:b|s:c|a:d');
 assert.equal(kinds(diffLines('a\nb\nc','a\nc')),'s:a|d:b|s:c');
 assert.equal(kinds(diffLines('a\nb\nc','a\nB\nc')),'s:a|d:b|a:B|s:c');
});

test('line numbers follow each side',()=>{
 const r=diffLines('x\ny\nz','x\nz\nw');
 const del=r.find(x=>x.type==='del'),add=r.find(x=>x.type==='add');
 assert.equal(del.text,'y');assert.equal(del.a,2);
 assert.equal(add.text,'w');assert.equal(add.b,3);
});

test('empty sides',()=>{
 assert.equal(kinds(diffLines('','a\nb')),'a:a|a:b');
 assert.equal(kinds(diffLines('a\nb','')),'d:a|d:b');
 assert.equal(diffStats(diffLines('','')).same,true);
});

test('a blank line is a line, not nothing',()=>{
 assert.equal(diffStats(diffLines('a\n\nb','a\nb')).removed,1);
});

test('diff is consistent: replaying the rows rebuilds both texts',()=>{
 const a=Array.from({length:60},(_,i)=>'line '+i).join('\n');
 const b=a.split('\n').filter((_,i)=>i%7!==0).concat(['tail 1','tail 2']).map((l,i)=>i===20?'changed':l).join('\n');
 const r=diffLines(a,b);
 assert.equal(r.filter(x=>x.type!=='add').map(x=>x.text).join('\n'),a);
 assert.equal(r.filter(x=>x.type!=='del').map(x=>x.text).join('\n'),b);
});

test('a very large rewrite still returns a correct (if coarse) answer quickly',()=>{
 const a=Array.from({length:3000},(_,i)=>'a'+i).join('\n'),b=Array.from({length:3000},(_,i)=>'b'+i).join('\n');
 const t=Date.now(),r=diffLines(a,b);
 assert.ok(Date.now()-t<2000);
 assert.equal(diffStats(r).removed,3000);assert.equal(diffStats(r).added,3000);
});

test('long unchanged stretches are folded, with context kept around changes',()=>{
 const a=Array.from({length:40},(_,i)=>'l'+i),b=[...a];b[20]='CHANGED';
 const out=withContext(diffLines(a.join('\n'),b.join('\n')),3);
 assert.equal(out[0].type,'gap');assert.equal(out[0].count,17);
 assert.equal(out.at(-1).type,'gap');
 assert.equal(out.filter(x=>x.type==='same').length,6);
});
