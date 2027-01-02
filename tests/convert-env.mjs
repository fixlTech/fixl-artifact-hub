// Shared helpers for the document-conversion tests: a Node stand-in for the browser's canvas and PDF.js,
// plus builders for small real PDF / Word files.
import {createCanvas,loadImage} from '@napi-rs/canvas';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import JSZip from 'jszip';

export const env={
 pdfjs,
 createCanvas:(w,h)=>{const canvas=createCanvas(w,h);return {canvas,ctx:canvas.getContext('2d'),toDataURL:(type,q)=>canvas.toDataURL(type,Math.round(q*100))}},
 loadImage:async bytes=>{const image=await loadImage(Buffer.from(bytes));return {width:image.width,height:image.height,image}},
 pdfOptions:{standardFontDataUrl:pathToFileURL(resolve(import.meta.dirname,'..','node_modules','pdfjs-dist','standard_fonts')+'/').href},
};

// A valid PDF with one page (300 x 200 pt) per content stream.
export function makePdf(streams){
 const objs=[];const add=s=>{objs.push(s);return objs.length};
 add('<</Type/Catalog/Pages 2 0 R>>');
 add('<</Type/Pages/Kids['+streams.map((_,i)=>(4+i*2)+' 0 R').join(' ')+']/Count '+streams.length+'>>');
 add('<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>');
 streams.forEach((c,i)=>{add('<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents '+(5+i*2)+' 0 R/Resources<</Font<</F1 3 0 R>>>>>>');add('<</Length '+c.length+'>>\nstream\n'+c+'\nendstream')});
 let out='%PDF-1.4\n';const offsets=[];
 objs.forEach((o,i)=>{offsets.push(out.length);out+=(i+1)+' 0 obj\n'+o+'\nendobj\n'});
 const xref=out.length;
 out+='xref\n0 '+(objs.length+1)+'\n0000000000 65535 f \n'+offsets.map(o=>String(o).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<</Size '+(objs.length+1)+'/Root 1 0 R>>\nstartxref\n'+xref+'\n%%EOF';
 return new Uint8Array(Buffer.from(out,'latin1'));
}
export const textPage=t=>'BT /F1 28 Tf 20 100 Td ('+t+') Tj ET';
// Thousands of small random rectangles: a page that JPEG cannot shrink, to exercise the size budget.
export function noisePage(seed){
 let x=seed*9301+49297;const r=()=>{x=(x*9301+49297)%233280;return x/233280};
 let s='';for(let i=0;i<3500;i++)s+=r().toFixed(2)+' '+r().toFixed(2)+' '+r().toFixed(2)+' rg '+(r()*290).toFixed(1)+' '+(r()*190).toFixed(1)+' '+(3+r()*9).toFixed(1)+' '+(3+r()*9).toFixed(1)+' re f\n';
 return s;
}

// A minimal but genuine .docx: a heading, a paragraph with bold text, and a 2 x 2 table.
export async function makeDocx({extraBody=''}={}){
 const W='xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
 const z=new JSZip();
 z.file('[Content_Types].xml','<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>');
 z.file('_rels/.rels','<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
 z.file('word/_rels/document.xml.rels','<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
 z.file('word/styles.xml','<?xml version="1.0" encoding="UTF-8"?><w:styles '+W+'><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>');
 z.file('word/document.xml','<?xml version="1.0" encoding="UTF-8"?><w:document '+W+'><w:body>'
  +'<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Quarterly report</w:t></w:r></w:p>'
  +'<w:p><w:r><w:t xml:space="preserve">Revenue grew </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>twelve percent</w:t></w:r><w:r><w:t>.</w:t></w:r></w:p>'
  +'<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Region</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Sales</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>North</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>42</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
  +extraBody+'</w:body></w:document>');
 return new Uint8Array(await z.generateAsync({type:'uint8array'}));
}
