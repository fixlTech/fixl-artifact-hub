import {z} from 'zod';
export const permissionKeys=['createArtifact','editArtifact','submitReview','comment','readEvidence','refreshEvidence','manageContext'];
export const contributor=Object.freeze({createArtifact:true,editArtifact:true,submitReview:true,comment:true,readEvidence:true,refreshEvidence:true,manageContext:false});
export const allPermissions=Object.freeze(Object.fromEntries(permissionKeys.map(k=>[k,true])));
export const permissionSchema=z.object(Object.fromEntries(permissionKeys.map(k=>[k,z.boolean()]))).strict().refine(p=>!p.refreshEvidence||p.readEvidence,{message:'Refreshing evidence requires permission to read evidence'});
export const contextSchema=z.array(z.object({label:z.string().trim().min(1).max(200),value:z.string().max(1000),kind:z.enum(['repository','folder','document','instruction'])})).max(30);
