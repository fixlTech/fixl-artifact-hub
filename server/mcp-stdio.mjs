import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {createMcp} from './mcp.mjs';
const base=process.env.FIXL_URL||'http://127.0.0.1:5050';
const token=process.env.FIXL_TOKEN;
if(!token){console.error('Set FIXL_TOKEN to your personal token from Artifact Hub integrations.');process.exit(1)}
const server=createMcp(async(method,path,body)=>{const r=await fetch(base+path,{method,headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const result=await r.json();if(!r.ok)throw new Error(result.error||'Request failed');return result});
await server.connect(new StdioServerTransport());
