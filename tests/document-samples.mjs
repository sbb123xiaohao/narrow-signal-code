import { crc32, deflateRawSync } from 'node:zlib';

export function samplePdf(pages) {
  const objects=[
    '<< /Type /Catalog /Pages 2 0 R >>','',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const refs=[];
  for(const page of pages){
    const number=objects.length+1;
    const text=page.replace(/[\\()]/g,'\\$&');
    const stream=page?'BT /F1 12 Tf 45 300 Td ('+text+') Tj ET':'';
    refs.push(number+' 0 R');
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 500] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(number+1)+' 0 R >>');
    objects.push('<< /Length '+Buffer.byteLength(stream)+' >>\nstream\n'+stream+'\nendstream');
  }
  objects[1]='<< /Type /Pages /Kids ['+refs.join(' ')+'] /Count '+pages.length+' >>';
  let pdf='%PDF-1.4\n';
  const offsets=objects.map((body,index)=>{
    const offset=Buffer.byteLength(pdf);
    pdf+=(index+1)+' 0 obj\n'+body+'\nendobj\n';
    return String(offset).padStart(10,'0')+' 00000 n \n';
  });
  const xref=Buffer.byteLength(pdf);
  pdf+='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'+offsets.join('');
  pdf+='trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
  return Buffer.from(pdf);
}

export const wordBody = value => '<?xml version="1.0" encoding="UTF-8"?>'+
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'+
  '<w:body>'+value+'</w:body></w:document>';

export function sampleZip(entries) {
  const records=[],directory=[];
  let offset=0;
  for(const [filename,value] of entries){
    const name=Buffer.from(filename),raw=Buffer.from(value),zip=deflateRawSync(raw);
    const local=Buffer.alloc(30),central=Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);
    local.writeUInt16LE(8,8);local.writeUInt32LE(crc32(raw),14);
    local.writeUInt32LE(zip.length,18);local.writeUInt32LE(raw.length,22);local.writeUInt16LE(name.length,26);
    central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE(20,4);
    local.copy(central,6,4,30);central.writeUInt32LE(offset,42);
    records.push(local,name,zip);directory.push(central,name);
    offset+=local.length+name.length+zip.length;
  }
  const end=Buffer.alloc(22),table=Buffer.concat(directory);
  end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);
  end.writeUInt32LE(table.length,12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...records,table,end]);
}

export function sampleDocx(xml) {
  return sampleZip([['word/document.xml',xml]]);
}
