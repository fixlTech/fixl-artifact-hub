import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {z} from 'zod';
import {contentSchema,inputSchema} from './store.mjs';
export function createMcp(call){
 const server=new McpServer({name:'Fixl Artifact Hub',version:'0.3.0'});
 function tool(name,description,inputSchema,fn){server.registerTool(name,{description,inputSchema},async args=>{try{return {content:[{type:'text',text:JSON.stringify(await fn(args),null,2)}]}}catch(e){return {isError:true,content:[{type:'text',text:e.message}]}}})}
 tool('get_my_identity','Show the currently authorized Fixl account and role.',{},()=>call('GET','/api/me'));
 tool('list_projects','List projects accessible to the authenticated employee or manager.',{},()=>call('GET','/api/projects'));
 tool('list_artifacts','List artifacts; optionally filter by project ID.',{projectId:z.string().optional()},({projectId})=>call('GET','/api/artifacts'+(projectId?'?projectId='+encodeURIComponent(projectId):'')));
 tool('get_project_context','Get saved repository/folder references and instructions. References do not grant repository or local filesystem access.',{projectId:z.string()},({projectId})=>call('GET','/api/projects/'+encodeURIComponent(projectId)));
 tool('list_project_repositories','List authorized repository branches linked to the selected project.',{projectId:z.string()},({projectId})=>call('GET','/api/projects/'+encodeURIComponent(projectId)+'/repositories'));
 tool('get_repository_evidence','Retrieve recent server-fetched commit snapshots for a project repository. Commit activity is not proof of completion.',{projectId:z.string(),repositoryId:z.string()},({projectId,repositoryId})=>call('GET','/api/projects/'+encodeURIComponent(projectId)+'/repositories/'+encodeURIComponent(repositoryId)+'/snapshots'));
 tool('get_artifact','Return artifact metadata, current published content and visible version history.',{artifactId:z.string()},({artifactId})=>call('GET','/api/artifacts/'+encodeURIComponent(artifactId)));
 tool('get_version','Read an authorized specific version.',{artifactId:z.string(),versionId:z.string()},({artifactId,versionId})=>call('GET','/api/artifacts/'+encodeURIComponent(artifactId)+'/versions/'+encodeURIComponent(versionId)));
 tool('create_artifact','Import an independent tracker, self-contained HTML, or text artifact into a project as an unpublished draft.',{projectId:z.string(),title:z.string(),content:contentSchema},args=>call('POST','/api/artifacts',{...args,origin:'claude'}));
 tool('create_draft','Save a new artifact version. First retrieve latest artifact and preserve existing data. Use current published ID as baseVersionId (null for unpublished artifact). Never claim unverified progress; cite evidence in evidence array.',{artifactId:z.string(),...inputSchema.omit({origin:true}).shape},({artifactId,...body})=>call('POST','/api/artifacts/'+encodeURIComponent(artifactId)+'/drafts',{...body,origin:'claude'}));
 tool('update_draft','Update your own draft with full replacement content. Supply the current published base version; rebase explicitly if stale.',{artifactId:z.string(),versionId:z.string(),...inputSchema.omit({origin:true}).shape},({artifactId,versionId,...body})=>call('PUT','/api/artifacts/'+encodeURIComponent(artifactId)+'/versions/'+encodeURIComponent(versionId),{...body,origin:'claude'}));
 tool('submit_for_review','Submit your saved draft to the manager. Does not publish.',{artifactId:z.string(),versionId:z.string()},({artifactId,versionId})=>call('POST','/api/artifacts/'+encodeURIComponent(artifactId)+'/versions/'+encodeURIComponent(versionId)+'/submit',{}));
 return server;
}
