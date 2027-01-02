// Fixed-window counter keyed by an arbitrary string (IP, user id, ...). The map is held to
// `max` entries: expired windows go first, and if every window is still live the ones closest
// to expiring are dropped too. Pruning only expired windows was not enough - the public
// /api/shared/:token route is keyed on the caller's address, so requests from many addresses
// inside one window left nothing to prune and the map grew without bound.
export function createLimiter({limit,windowMs,max=5000}){
 const hits=new Map();
 return {
  // Counts one attempt and returns true while the key is still within its limit.
  hit(key,perKeyLimit=limit){
   const now=Date.now();
   if(hits.size>=max&&!hits.has(key)){
    for(const [k,v] of hits)if(v.until<=now)hits.delete(k);
    if(hits.size>=max){
     // Every window is live. Drop the soonest to expire - they were about to reset anyway.
     const doomed=[...hits.entries()].sort((a,b)=>a[1].until-b[1].until).slice(0,Math.ceil(max/10));
     for(const [k] of doomed)hits.delete(k);
    }
   }
   let slot=hits.get(key);
   if(!slot||slot.until<=now){slot={n:0,until:now+windowMs};hits.set(key,slot)}
   return ++slot.n<=perKeyLimit;
  },
  reset(key){hits.delete(key)},
  get size(){return hits.size}
 };
}
