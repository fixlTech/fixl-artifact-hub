// Line-by-line comparison of two texts, for the version history "see what changed" view.
// Returns rows of {type:'same'|'add'|'del', text, a?, b?} (a/b are 1-based line numbers).
//
// Common lines at the start and end are matched first, then a longest-common-subsequence
// pass handles the middle. The middle is capped so a huge rewrite cannot freeze the page:
// past the cap the whole middle is reported as removed-then-added, which is still correct,
// just less precise.
const MAX_CELLS=4_000_000;

export function diffLines(before,after){
 const A=before===''?[]:String(before).split('\n'),B=after===''?[]:String(after).split('\n');
 let s=0;
 while(s<A.length&&s<B.length&&A[s]===B[s])s++;
 let ea=A.length,eb=B.length;
 while(ea>s&&eb>s&&A[ea-1]===B[eb-1]){ea--;eb--}
 const rows=[];
 for(let i=0;i<s;i++)rows.push({type:'same',text:A[i],a:i+1,b:i+1});
 const a=A.slice(s,ea),b=B.slice(s,eb);
 const n=a.length,m=b.length;
 if(n*m>MAX_CELLS||!n||!m){
  a.forEach((t,i)=>rows.push({type:'del',text:t,a:s+i+1}));
  b.forEach((t,i)=>rows.push({type:'add',text:t,b:s+i+1}));
 }else{
  // lcs[i][j] = length of the longest common subsequence of a[i..] and b[j..]
  const w=m+1,lcs=new Uint32Array((n+1)*w);
  for(let i=n-1;i>=0;i--)for(let j=m-1;j>=0;j--)lcs[i*w+j]=a[i]===b[j]?lcs[(i+1)*w+j+1]+1:Math.max(lcs[(i+1)*w+j],lcs[i*w+j+1]);
  let i=0,j=0;
  while(i<n&&j<m){
   if(a[i]===b[j]){rows.push({type:'same',text:a[i],a:s+i+1,b:s+j+1});i++;j++}
   else if(lcs[(i+1)*w+j]>=lcs[i*w+j+1]){rows.push({type:'del',text:a[i],a:s+i+1});i++}
   else{rows.push({type:'add',text:b[j],b:s+j+1});j++}
  }
  for(;i<n;i++)rows.push({type:'del',text:a[i],a:s+i+1});
  for(;j<m;j++)rows.push({type:'add',text:b[j],b:s+j+1});
 }
 for(let k=ea;k<A.length;k++)rows.push({type:'same',text:A[k],a:k+1,b:eb+(k-ea)+1});
 return rows;
}

export function diffStats(rows){
 let added=0,removed=0;
 for(const r of rows){if(r.type==='add')added++;else if(r.type==='del')removed++}
 return {added,removed,same:added===0&&removed===0};
}

// Hide long stretches of unchanged lines, keeping `context` lines around every change.
// A hidden stretch becomes {type:'gap',count}.
export function withContext(rows,context=3){
 const keep=new Array(rows.length).fill(false);
 rows.forEach((r,i)=>{if(r.type!=='same')for(let k=Math.max(0,i-context);k<=Math.min(rows.length-1,i+context);k++)keep[k]=true});
 const out=[];let gap=0;
 rows.forEach((r,i)=>{if(keep[i]){if(gap){out.push({type:'gap',count:gap});gap=0}out.push(r)}else gap++});
 if(gap)out.push({type:'gap',count:gap});
 return out;
}
