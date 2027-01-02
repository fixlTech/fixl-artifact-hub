// Browser wiring for convert.js: supplies canvas drawing and PDF.js. Loaded on demand (dynamic import),
// so the conversion libraries only download when someone actually imports a document.
import {convertFile} from './convert.js';

let pdfEnv=null;
async function pdfjs(){
 if(!pdfEnv){
  const [lib,worker]=await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'),import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')]);
  lib.GlobalWorkerOptions.workerSrc=worker.default;   // served from this site, which the page CSP allows
  pdfEnv=lib;
 }
 return pdfEnv;
}
const createCanvas=(w,h)=>{
 const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
 return {canvas,ctx:canvas.getContext('2d'),toDataURL:(type,q)=>canvas.toDataURL(type,q)};
};
const loadImage=async(bytes,mime)=>{const bmp=await createImageBitmap(new Blob([bytes],{type:mime}));return {width:bmp.width,height:bmp.height,image:bmp}};

export async function convertInBrowser(doc){
 const isPdf=/\.pdf$/i.test(doc.name)||(doc.bytes[0]===0x25&&doc.bytes[1]===0x50&&doc.bytes[2]===0x44&&doc.bytes[3]===0x46);
 return convertFile(doc,{createCanvas,loadImage,pdfOptions:{useSystemFonts:true,isEvalSupported:false},...(isPdf?{pdfjs:await pdfjs()}:{})});
}
