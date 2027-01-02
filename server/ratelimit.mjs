// Fixed-window counter keyed by an arbitrary string (IP, user id, ...). Expired windows are
// dropped whenever the map grows past `max`, so a stream of one-off keys cannot grow it forever.
export function createLimiter({limit,windowMs,max=5000}){
 const hits=new Map();
 return {
  // Counts one attempt and returns true while the key is still within its limit.
  hit(key,perKeyLimit=limit){
   const now=Date.now();
   if(hits.size>max)for(const [k,v] of hits)if(v.until<=now)hits.delete(k);
   let slot=hits.get(key);
   if(!slot||slot.until<=now){slot={n:0,until:now+windowMs};hits.set(key,slot)}
   return ++slot.n<=perKeyLimit;
  },
  reset(key){hits.delete(key)},
  get size(){return hits.size}
 };
}
