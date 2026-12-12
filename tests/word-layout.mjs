import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {getDocumentProxy} from 'unpdf';
import {sampleZip} from './document-samples.mjs';
import {renderWord} from '../dist/server/word-layout.js';

const word='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const office='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageRels='http://schemas.openxmlformats.org/package/2006/relationships';
const ns='xmlns:w="'+word+'" xmlns:r="'+office+'"';
const xml=body=>'<?xml version="1.0" encoding="UTF-8"?>'+body;
const para=text=>'<w:p><w:r><w:t>'+text+'</w:t></w:r></w:p>';
const rel=(id,type,target)=>'<Relationship Id="'+id+'" Type="'+office+'/'+type+'" Target="'+target+'"/>';
const section=(width,height,extra='')=>'<w:sectPr><w:headerReference w:type="default" r:id="layoutHeader"/>'+
  '<w:footerReference w:type="default" r:id="layoutFooter"/>'+extra+
  '<w:pgSz w:w="'+width+'" w:h="'+height+'"'+(width>height?' w:orient="landscape"':'')+'/>'+
  '<w:pgMar w:top="1100" w:right="900" w:bottom="1100" w:left="900" w:header="360" w:footer="360"/>'+
  '</w:sectPr>';

async function layoutFixture() {
  const image=await fs.readFile(new URL('../static/icon.png',import.meta.url));
  const table='<w:tbl><w:tblPr><w:tblW w:w="5200" w:type="dxa"/></w:tblPr>'+
    '<w:tblGrid><w:gridCol w:w="2600"/><w:gridCol w:w="2600"/></w:tblGrid>'+
    '<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:shd w:fill="DDEEDD"/></w:tcPr>'+para('Merged table heading')+'</w:tc></w:tr>'+
    '<w:tr><w:tc>'+para('Left cell')+'</w:tc><w:tc>'+para('Right cell')+'</w:tc></w:tr></w:tbl>';
  const drawing='<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">'+
    '<wp:extent cx="457200" cy="457200"/><wp:docPr id="1" name="Layout icon"/>'+
    '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'+
    '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="1" name="icon.png"/><pic:cNvPicPr/></pic:nvPicPr>'+
    '<pic:blipFill><a:blip r:embed="layoutImage"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>'+
    '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="457200" cy="457200"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>'+
    '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
  return sampleZip([
    ['[Content_Types].xml',xml('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'+
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'+
      '<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>'+
      ['document:document.main','header1:header','footer1:footer'].map(part=>{
        const [name,type]=part.split(':');
        return '<Override PartName="/word/'+name+'.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.'+type+'+xml"/>';
      }).join('')+'</Types>')],
    ['_rels/.rels',xml('<Relationships xmlns="'+packageRels+'">'+rel('layoutDocument','officeDocument','word/document.xml')+'</Relationships>')],
    ['word/_rels/document.xml.rels',xml('<Relationships xmlns="'+packageRels+'">'+rel('layoutHeader','header','header1.xml')+
      rel('layoutFooter','footer','footer1.xml')+rel('layoutImage','image','media/icon.png')+'</Relationships>')],
    ['word/header1.xml',xml('<w:hdr '+ns+'>'+para('Layout header')+'</w:hdr>')],
    ['word/footer1.xml',xml('<w:ftr '+ns+'><w:p><w:r><w:t xml:space="preserve">Page number </w:t></w:r>'+
      '<w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p></w:ftr>')],
    ['word/document.xml',xml('<w:document '+ns+'><w:body>'+para('Portrait section')+table+drawing+
      '<w:p><w:pPr>'+section(12240,15840,'<w:type w:val="nextPage"/>')+'</w:pPr></w:p>'+
      para('Landscape section')+'<w:p><w:r><w:br w:type="page"/></w:r></w:p>'+
      para('Explicit page break')+section(15840,12240)+'</w:body></w:document>')],
    ['word/media/icon.png',image],
  ]);
}

test('Writer keeps multi-section orientation, headers, page fields, merged cells and inline images',async()=>{
  const bytes=await renderWord(await layoutFixture(),AbortSignal.timeout(30_000));
  const pdf=await getDocumentProxy(new Uint8Array(bytes));
  assert.equal(pdf.numPages,3);
  for(const [index,sample] of ['Portrait section','Landscape section','Explicit page break'].entries()){
    const page=await pdf.getPage(index+1), box=page.getViewport({scale:1});
    assert.equal(box.height>box.width,index===0);
    const text=(await page.getTextContent()).items.map(item=>item.str??'').join(' ');
    assert.ok(text.includes(sample),text);
    assert.ok(text.includes('Layout header'),text);
    assert.match(text,new RegExp('Page number\\s+'+(index+1)));
    if(index===0){
      for(const cell of ['Merged table heading','Left cell','Right cell'])assert.ok(text.includes(cell),text);
      assert.ok((await page.getOperatorList()).fnArray.some(op=>op===85||op===82),'embedded image');
    }
  }
});
