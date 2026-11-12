'use strict';
const fs=require('fs');const os=require('os');const path=require('path');
function buildSamplePDF(){
  const pages=['Page 1 / CAD Viewer','Page 2 / PDF 支持','Page 3 / 审图'];
  const objs=[];
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  objs.push('<< /Type /Pages /Kids [3 0 R 5 0 R 7 0 R] /Count 3 >>');
  const content=t=>'BT /F1 28 Tf 50 770 Td ('+t+') Tj ET\n1 0 0 RG 3 w 50 700 m 360 700 l 360 470 l 50 470 l 50 700 l S\n0 0 1 RG 2 w 90 640 m 320 640 l 320 510 l 90 510 l 90 640 l S';
  const pageObj=r=>'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 9 0 R >> >> /Contents '+r+' 0 R >>';
  const streamObj=body=>{const b=Buffer.from(body,'latin1');return '<< /Length '+b.length+' >>\nstream\n'+body+'\nendstream';};
  objs.push(pageObj(4));objs.push(streamObj(content(pages[0])));
  objs.push(pageObj(6));objs.push(streamObj(content(pages[1])));
  objs.push(pageObj(8));objs.push(streamObj(content(pages[2])));
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let pdf='%PDF-1.4\n';const offsets=[];
  objs.forEach((body,i)=>{offsets[i]=Buffer.byteLength(pdf,'latin1');pdf+=(i+1)+' 0 obj\n'+body+'\nendobj\n';});
  const xref=Buffer.byteLength(pdf,'latin1');let x='xref\n0 '+(objs.length+1)+'\n0000000000 65535 f \n';
  for(let i=0;i<objs.length;i++)x+=String(offsets[i]).padStart(10,'0')+' 00000 n \n';
  pdf+=x+'trailer\n<< /Size '+(objs.length+1)+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF';
  return Buffer.from(pdf,'latin1');
}
function writeTempPDF(){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cad-pdf-'));const file=path.join(dir,'sample.pdf');fs.writeFileSync(file,buildSamplePDF());return {file,dir};}
module.exports={buildSamplePDF,writeTempPDF};