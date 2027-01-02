// The model-neutral layer: both adapters are exercised against local servers that speak each provider's real
// wire format, so the translation of messages, tools, streaming and errors is checked end to end.
// (These use stand-in servers: they prove the adapters follow the documented formats, not that a particular
// vendor's live service accepts a particular model name. Try a real key with "Test connection" in Settings.)
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {anthropicProvider,openAiProvider,toOpenAiMessages,ProviderError} from '../server/ai-providers.mjs';
import {friendlyError,agentLoop} from '../server/ai-loop.mjs';

let openai,anthropic,seen=[];
const readBody=req=>new Promise(r=>{let b='';req.on('data',c=>b+=c);req.on('end',()=>r(b?JSON.parse(b):{}))});
const sse=(res,events)=>{res.writeHead(200,{'Content-Type':'text/event-stream'});for(const e of events)res.write(e);res.end()};
const oa=o=>'data: '+JSON.stringify(o)+'\n\n';
const an=(type,o)=>'event: '+type+'\ndata: '+JSON.stringify({type,...o})+'\n\n';

before(async()=>{
 openai=http.createServer(async(req,res)=>{
  const body=await readBody(req);seen.push({url:req.url,auth:req.headers.authorization,body});
  const last=body.messages.at(-1);
  if(body.model==='bad-key'){res.writeHead(401,{'Content-Type':'application/json'});return res.end(JSON.stringify({error:{message:'Incorrect API key provided: sk-secret-1234'}}))}
  if(body.model==='no-model'){res.writeHead(404,{'Content-Type':'application/json'});return res.end(JSON.stringify({error:{message:'model not found'}}))}
  if(last.role==='user'&&/weather/.test(last.content)){
   // a tool call whose arguments arrive in pieces, as real services send them
   return sse(res,[oa({choices:[{delta:{role:'assistant',content:'Checking. '}}]}),
    oa({choices:[{delta:{tool_calls:[{index:0,id:'call_1',type:'function',function:{name:'get_weather',arguments:''}}]}}]}),
    oa({choices:[{delta:{tool_calls:[{index:0,function:{arguments:'{"city":"Ro'}}]}}]}),
    oa({choices:[{delta:{tool_calls:[{index:0,function:{arguments:'me"}'}}]}}]}),
    oa({choices:[{delta:{},finish_reason:'tool_calls'}]}),
    oa({choices:[],usage:{prompt_tokens:21,completion_tokens:9}}),'data: [DONE]\n\n']);
  }
  if(last.role==='tool')return sse(res,[oa({choices:[{delta:{content:'It is sunny in Rome.'}}]}),oa({choices:[{delta:{},finish_reason:'stop'}]}),oa({choices:[],usage:{prompt_tokens:40,completion_tokens:6}}),'data: [DONE]\n\n']);
  if(/long/.test(last.content))return sse(res,[oa({choices:[{delta:{content:'cut off'},finish_reason:'length'}]}),'data: [DONE]\n\n']);
  sse(res,[oa({choices:[{delta:{content:'Hel'}}]}),oa({choices:[{delta:{content:'lo'}}]}),oa({choices:[{delta:{},finish_reason:'stop'}]}),'data: [DONE]\n\n']);
 }).listen(0,'127.0.0.1');
 anthropic=http.createServer(async(req,res)=>{
  const body=await readBody(req);seen.push({url:req.url,key:req.headers['x-api-key']||(req.headers.authorization||'').replace(/^Bearer /,''),body});
  if(body.model==='bad-key'){res.writeHead(401,{'Content-Type':'application/json'});return res.end(JSON.stringify({type:'error',error:{type:'authentication_error',message:'invalid x-api-key'}}))}
  const last=body.messages.at(-1);
  const start=an('message_start',{message:{id:'msg_1',type:'message',role:'assistant',model:body.model,content:[],stop_reason:null,usage:{input_tokens:30,output_tokens:1}}});
  if(typeof last.content==='string'&&/weather/.test(last.content)){
   return sse(res,[start,an('content_block_start',{index:0,content_block:{type:'text',text:''}}),an('content_block_delta',{index:0,delta:{type:'text_delta',text:'Checking. '}}),an('content_block_stop',{index:0}),
    an('content_block_start',{index:1,content_block:{type:'tool_use',id:'tu_1',name:'get_weather',input:{}}}),an('content_block_delta',{index:1,delta:{type:'input_json_delta',partial_json:'{"city":'}}),an('content_block_delta',{index:1,delta:{type:'input_json_delta',partial_json:'"Rome"}'}}),an('content_block_stop',{index:1}),
    an('message_delta',{delta:{stop_reason:'tool_use',stop_sequence:null},usage:{output_tokens:12}}),an('message_stop',{})]);
  }
  sse(res,[start,an('content_block_start',{index:0,content_block:{type:'text',text:''}}),an('content_block_delta',{index:0,delta:{type:'text_delta',text:'Hello there'}}),an('content_block_stop',{index:0}),an('message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:4}}),an('message_stop',{})]);
 }).listen(0,'127.0.0.1');
 await Promise.all([openai,anthropic].map(s=>new Promise(r=>s.on('listening',r))));
});
after(()=>{openai.close();anthropic.close()});
const oaUrl=()=>'http://127.0.0.1:'+openai.address().port+'/v1';
const anUrl=()=>'http://127.0.0.1:'+anthropic.address().port;
const TOOL={name:'get_weather',description:'Weather for a city',input_schema:{type:'object',properties:{city:{type:'string'}},required:['city']}};

test('OpenAI-compatible: text streams in pieces and usage is reported',async()=>{
 const p=openAiProvider({apiKey:'k-1',baseUrl:oaUrl()});const pieces=[];
 const out=await p.complete({model:'m',system:'be brief',messages:[{role:'user',content:'hi'}],maxTokens:100,onText:t=>pieces.push(t)});
 assert.deepEqual(pieces,['Hel','lo']);assert.deepEqual(out.content,[{type:'text',text:'Hello'}]);assert.equal(out.stopReason,'end');
 const sent=seen.at(-1);
 assert.equal(sent.url,'/v1/chat/completions');assert.equal(sent.auth,'Bearer k-1');
 assert.deepEqual(sent.body.messages.slice(0,2),[{role:'system',content:'be brief'},{role:'user',content:'hi'}]);
 assert.equal(sent.body.max_tokens,100,'compatible servers get max_tokens');
});

test('OpenAI-compatible: a tool call split across chunks is reassembled, and the result goes back as a "tool" message',async()=>{
 const p=openAiProvider({apiKey:'k',baseUrl:oaUrl()});
 const first=await p.complete({model:'m',system:'s',tools:[TOOL],messages:[{role:'user',content:'weather please'}],maxTokens:50});
 assert.equal(first.stopReason,'tool_use');
 assert.deepEqual(first.content[1],{type:'tool_use',id:'call_1',name:'get_weather',input:{city:'Rome'}});
 assert.deepEqual(first.usage,{input:21,output:9});
 assert.deepEqual(seen.at(-1).body.tools[0],{type:'function',function:{name:'get_weather',description:'Weather for a city',parameters:TOOL.input_schema}});
 const convo=[{role:'user',content:'weather please'},{role:'assistant',content:first.content},{role:'user',content:[{type:'tool_result',tool_use_id:'call_1',content:'{"temp":"sunny"}'}]}];
 const second=await p.complete({model:'m',system:'s',tools:[TOOL],messages:convo,maxTokens:50});
 assert.equal(second.content[0].text,'It is sunny in Rome.');
 const wire=seen.at(-1).body.messages;
 assert.equal(wire[2].role,'assistant');assert.equal(wire[2].tool_calls[0].function.arguments,'{"city":"Rome"}');
 assert.deepEqual(wire[3],{role:'tool',tool_call_id:'call_1',content:'{"temp":"sunny"}'});
});

test('OpenAI-compatible: a cut-off reply is reported as max_tokens, and OpenAI itself gets max_completion_tokens',async()=>{
 const p=openAiProvider({apiKey:'k',baseUrl:oaUrl()});
 assert.equal((await p.complete({model:'m',system:'s',messages:[{role:'user',content:'long answer'}],maxTokens:5})).stopReason,'max_tokens');
 let sent;const fake=openAiProvider({apiKey:'k',baseUrl:'https://api.openai.com/v1',fetchImpl:async(u,o)=>{sent=JSON.parse(o.body);return new Response('data: [DONE]\n\n',{status:200})}});
 await fake.complete({model:'m',system:'s',messages:[{role:'user',content:'x'}],maxTokens:7});
 assert.equal(sent.max_completion_tokens,7);assert.equal(sent.max_tokens,undefined);
});

test('OpenAI-compatible: a local model needs no key, and no Authorization header is sent',async()=>{
 await openAiProvider({baseUrl:oaUrl()}).complete({model:'llama',system:'s',messages:[{role:'user',content:'hi'}],maxTokens:10});
 assert.equal(seen.at(-1).auth,undefined);
});

test('OpenAI-compatible: errors carry the status, and the person is never shown the service\'s own message',async()=>{
 const p=openAiProvider({apiKey:'k',baseUrl:oaUrl()});
 const e=await p.complete({model:'bad-key',system:'s',messages:[{role:'user',content:'x'}],maxTokens:5}).catch(x=>x);
 assert.ok(e instanceof ProviderError);assert.equal(e.status,401);assert.equal(e.retryable,false);
 assert.match(e.message,/sk-secret-1234/,'the raw message is kept for the server log');
 assert.doesNotMatch(friendlyError(e),/sk-secret|1234/,'but the person never sees it');
 assert.match(friendlyError(e),/Settings/);
 assert.match(friendlyError(await p.complete({model:'no-model',system:'s',messages:[{role:'user',content:'x'}],maxTokens:5}).catch(x=>x)),/model name/);
 const down=await openAiProvider({apiKey:'k',baseUrl:'http://127.0.0.1:9/v1'}).complete({model:'m',system:'s',messages:[{role:'user',content:'x'}],maxTokens:5}).catch(x=>x);
 assert.ok(down instanceof ProviderError);assert.equal(down.retryable,true);assert.match(friendlyError(down),/Could not reach/);
});

test('message translation: a turn with tool results and trailing text keeps its order',()=>{
 const wire=toOpenAiMessages('sys',[{role:'user',content:'q'},{role:'assistant',content:[{type:'tool_use',id:'a',name:'t',input:{x:1}},{type:'tool_use',id:'b',name:'t',input:{}}]},{role:'user',content:[{type:'tool_result',tool_use_id:'a',content:'1'},{type:'tool_result',tool_use_id:'b',content:'2',is_error:true}]}]);
 assert.deepEqual(wire.map(m=>m.role),['system','user','assistant','tool','tool']);
 assert.equal(wire[2].content,null);assert.equal(wire[2].tool_calls.length,2);
 assert.deepEqual(wire.slice(3).map(m=>m.tool_call_id),['a','b']);
});

test('Anthropic adapter: text and tool use stream through the real SDK and come back in the neutral shape',async()=>{
 const p=anthropicProvider({apiKey:'ak-1',baseUrl:anUrl()});const pieces=[];
 const plain=await p.complete({model:'m',system:'s',messages:[{role:'user',content:'hello'}],maxTokens:50,onText:t=>pieces.push(t)});
 assert.equal(plain.content[0].text,'Hello there');assert.equal(plain.stopReason,'end');assert.equal(pieces.join(''),'Hello there');
 assert.deepEqual(plain.usage,{input:30,output:4});assert.equal(seen.at(-1).key,'ak-1');
 const tool=await p.complete({model:'m',system:'s',tools:[TOOL],messages:[{role:'user',content:'weather please'}],maxTokens:50});
 assert.equal(tool.stopReason,'tool_use');assert.deepEqual(tool.content.at(-1),{type:'tool_use',id:'tu_1',name:'get_weather',input:{city:'Rome'}});
 assert.deepEqual(seen.at(-1).body.tools[0],TOOL);
});

test('Anthropic adapter: a rejected key becomes a ProviderError with its status',async()=>{
 const e=await anthropicProvider({apiKey:'x',baseUrl:anUrl()}).complete({model:'bad-key',system:'s',messages:[{role:'user',content:'x'}],maxTokens:5}).catch(x=>x);
 assert.ok(e instanceof ProviderError);assert.equal(e.status,401);assert.match(friendlyError(e),/did not accept/);
});

test('the same loop drives both providers: tool call, tool result, final answer',async()=>{
 for(const [name,provider] of [['openai',openAiProvider({apiKey:'k',baseUrl:oaUrl()})],['anthropic',anthropicProvider({apiKey:'k',baseUrl:anUrl()})]]){
  const convo=[{role:'user',content:'weather please'}];const ran=[];let usage=0;
  const out=await agentLoop({picked:{provider,model:'m',maxTokens:100},system:'s',tools:[TOOL],convo,execute:async b=>{ran.push(b.input);return {content:'{"temp":"sunny"}'}},onUsage:u=>usage+=u.input+u.output});
  assert.equal(out.status,'end',name);assert.deepEqual(ran,[{city:'Rome'}],name);assert.ok(usage>0,name);
 }
});

test('the loop falls back to a second model only when the first fails before doing anything',async()=>{
 const broken={complete:async()=>{throw new ProviderError('overloaded',{status:503})}};
 const good={complete:async({onText})=>{onText?.('ok');return {content:[{type:'text',text:'ok'}],stopReason:'end',usage:{input:1,output:1}}}};
 let switched=null;
 const out=await agentLoop({picked:{provider:broken,model:'a',maxTokens:10},fallback:{provider:good,model:'b',maxTokens:10},system:'s',tools:[],convo:[{role:'user',content:'x'}],execute:async()=>({content:''}),onFallback:p=>switched=p.model});
 assert.equal(out.status,'end');assert.equal(switched,'b');assert.equal(out.picked.model,'b');
 // a rejected key is not a transient problem, so it does not silently switch models
 const rejected={complete:async()=>{throw new ProviderError('no',{status:401})}};
 await assert.rejects(agentLoop({picked:{provider:rejected,model:'a',maxTokens:10},fallback:{provider:good,model:'b',maxTokens:10},system:'s',tools:[],convo:[{role:'user',content:'x'}],execute:async()=>({content:''})}),/no/);
});
