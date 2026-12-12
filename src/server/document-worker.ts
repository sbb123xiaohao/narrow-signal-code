import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';
import { getDocument } from 'unpdf/pdfjs';
import { fromBuffer } from 'yauzl';
import { SaxesParser } from 'saxes';
import { clipDocumentText, documentPageLimit, documentTextLimit, pdfHeading, selectedPdfText } from '../shared/documents.js';
import type { DocumentKind, PdfText, PdfTextPage, WordBlock, WordCell, WordParagraph, WordRun, WordText } from '../shared/documents.js';
import type { SaxesTagNS } from 'saxes';

class DocumentError extends Error {}

async function pdf(bytes: Uint8Array, allowScannedPdf: boolean): Promise<PdfText> {
  const root = new URL('../public/pdf-assets/',import.meta.url);
  // The PDF.js factories validate a trailing slash before reading these local paths.
  const assetPath = (name: string) => fileURLToPath(new URL(name + '/', root)).replaceAll(path.sep, '/');
  const job = getDocument({
    data:bytes, verbosity:0, cMapUrl:assetPath('cmaps'), cMapPacked:true,
    standardFontDataUrl:assetPath('standard_fonts'), useWorkerFetch:false,
    useSystemFonts:false, useWasm:false, disableFontFace:true,
  });
  try {
    const doc = await job.promise;
    const pages = doc.numPages;
    if(pages<1)throw new DocumentError('document_invalid');
    let used=0,clipped=false;
    const pageTexts:PdfTextPage[]=[];
    for (let number=1; number<=Math.min(pages,documentPageLimit); number++) {
      const page = await doc.getPage(number);
      const content = await page.getTextContent();
      const source = content.items.flatMap(item=>'str' in item?[item.str+(item.hasEOL?'\n':'')]:[])
        .join('').replace(/\0/g,'').trim();
      page.cleanup();
      if(!source){pageTexts.push({number,text:''});continue;}
      const overhead=Buffer.byteLength(pdfHeading(number))+(used?2:0);
      const piece=clipDocumentText(source,documentTextLimit-used-overhead);
      pageTexts.push({number,text:piece.text});
      if(piece.text)used+=overhead+Buffer.byteLength(piece.text);
      if(piece.truncated||used>=documentTextLimit){clipped=piece.truncated;break;}
    }
    const text=selectedPdfText(pageTexts);
    if (!text && !allowScannedPdf) throw new DocumentError('pdf_text_missing');
    return {kind:'pdf',text,pages,readPages:pageTexts.length,pageTexts,truncated:clipped||pageTexts.length<pages};
  } catch (e) {
    if (e instanceof Error && e.name==='PasswordException') throw new DocumentError('pdf_password');
    throw e;
  } finally { await job.destroy(); }
}

const xmlLimit = 6 * 1024 * 1024;
function documentXml(bytes: Uint8Array): Promise<Buffer> {
  return new Promise((resolve,reject)=>{
    fromBuffer(Buffer.from(bytes),{lazyEntries:true,validateEntrySizes:true},(error,zip)=>{
      if (error || !zip){reject(error);return;}
      zip.once('error',reject);
      zip.once('end',()=>reject(new DocumentError('document_invalid')));
      zip.on('entry',entry=>{
        if (entry.fileName!=='word/document.xml') {zip.readEntry();return;}
        if (entry.uncompressedSize>xmlLimit) {
          zip.close();reject(new DocumentError('document_content_large'));return;
        }
        zip.openReadStream(entry,(failure,stream)=>{
          if (failure || !stream) {zip.close();reject(failure);return;}
          const read = async () => {
            const chunks:Buffer[]=[];
            let size=0;
            for await (const chunk of stream) {
              size+=chunk.length;
              if (size>xmlLimit) throw new DocumentError('document_content_large');
              chunks.push(chunk);
            }
            return Buffer.concat(chunks,size);
          };
          void read().then(resolve,reject).finally(()=>zip.close());
        });
      });
      zip.readEntry();
    });
  });
}

const wordNamespaces = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
]);
const wordAttribute=(tag:SaxesTagNS,name:string)=>Object.values(tag.attributes)
  .find(attr=>wordNamespaces.has(attr.uri)&&attr.local===name)?.value;
function wordTwips(value:string|undefined,min:number,max:number) {
  if(value===undefined||!/^-?\d+$/.test(value))return;
  const n=Number(value)/20;
  if(Number.isFinite(n)&&n>=min&&n<=max)return n;
}
const wordEnabled=(value:string|undefined)=>!['0','false','off','none'].includes(value??'');
async function docx(bytes: Uint8Array): Promise<WordText> {
  const xml = await documentXml(bytes);
  const encoding = xml[0]===0xff && xml[1]===0xfe?'utf-16le':xml[0]===0xfe && xml[1]===0xff?'utf-16be':'utf-8';
  const parser = new SaxesParser({xmlns:true});
  const pieces:string[]=[];
  let body = false, text = false;
  const blocks:WordBlock[]=[];
  let tableDepth=0,paragraphDepth=0,paragraphStart=0;
  const tags:string[]=[];
  let layout:Partial<WordParagraph>={},runs:WordRun[]=[],run:{start:number;style:Omit<WordRun,'text'>}|undefined;
  let runCount=0,skipRuns=false,pageBeforeNext=false;
  let table:WordCell[][]|undefined,row:WordCell[]|undefined,cell:{start:number;columns:number}|undefined;
  let previewUnits=0,previewBytes=0,previewTruncated=false;
  const previewPiece=(start:number,allowEmpty=false)=>{
    if(previewTruncated)return;
    const plain=pieces.slice(start).join('').trim();
    if(!plain&&!allowEmpty)return;
    if(previewUnits>=2_000){previewTruncated=true;return;}
    const piece=clipDocumentText(plain,documentTextLimit-previewBytes);
    previewUnits++;
    previewBytes+=Buffer.byteLength(piece.text);
    previewTruncated=piece.truncated;
    return piece.text;
  };
  parser.on('doctype',()=>{throw new DocumentError('document_invalid');});
  parser.on('opentag',tag=>{
    const parent=tags.at(-1);
    const w=wordNamespaces.has(tag.uri);
    tags.push(w?tag.local:'');
    if(!w)return;
    if(tag.local==='body')body=true;
    if(!body)return;
    if(tag.local==='t')text=true;
    if(tag.local==='tab')pieces.push('\t');
    if(tag.local==='br'||tag.local==='cr')pieces.push('\n');
    if(tag.local==='br'&&wordAttribute(tag,'type')==='page')pageBeforeNext=true;
    if(tag.local==='tbl'&&++tableDepth===1)table=[];
    if(tag.local==='tr'&&tableDepth===1)row=[];
    if(tag.local==='tc'&&tableDepth===1&&row)cell={start:pieces.length,columns:1};
    if(tag.local==='gridSpan'&&tableDepth===1&&cell){
      const columns=Number(wordAttribute(tag,'val'));
      if(Number.isInteger(columns)&&columns>1&&columns<=63)cell.columns=columns;
    }
    if(tag.local==='p'&&!tableDepth&&paragraphDepth++===0){
      paragraphStart=pieces.length;
      layout=pageBeforeNext?{pageBefore:true}:{};
      runs=[];run=undefined;skipRuns=false;pageBeforeNext=false;
    }
    if(tableDepth||paragraphDepth!==1||previewTruncated)return;
    const value=wordAttribute(tag,'val');
    if(parent==='pPr'){
      if(tag.local==='pStyle'){
        const heading=value?.match(/^Heading([1-6])$/i)?.[1];
        if(heading)layout.heading=Number(heading);
        else if(value==='Title')layout.heading=1;
      }
      if(tag.local==='jc'){
        if(value==='left'||value==='center'||value==='right')layout.align=value;
        else if(value==='both'||value==='distribute')layout.align='justify';
      }
      if(tag.local==='pageBreakBefore'&&wordEnabled(value))layout.pageBefore=true;
      if(tag.local==='spacing'){
        const before=wordTwips(wordAttribute(tag,'before'),0,72),after=wordTwips(wordAttribute(tag,'after'),0,72);
        if(before!==undefined)layout.before=before;
        if(after!==undefined)layout.after=after;
      }
      if(tag.local==='ind'){
        const indent=wordTwips(wordAttribute(tag,'firstLine'),0,120);
        if(indent!==undefined)layout.indent=indent;
      }
    }
    if(tag.local==='r'&&!skipRuns)run={start:pieces.length,style:{}};
    if(run&&parent==='rPr'){
      if(tag.local==='b'&&wordEnabled(value))run.style.bold=true;
      if(tag.local==='i'&&wordEnabled(value))run.style.italic=true;
      if(tag.local==='u'&&wordEnabled(value))run.style.underline=true;
      if(tag.local==='sz'&&value&&/^\d+$/.test(value)&&Number(value)>=12&&Number(value)<=144)run.style.size=Number(value)/2;
      if(tag.local==='color'&&value&&/^[0-9a-f]{6}$/i.test(value))run.style.color=value;
    }
  });
  const append = (value:string)=>{if(text)pieces.push(value);};
  parser.on('text',append);
  parser.on('cdata',append);
  parser.on('closetag',tag=>{
    tags.pop();
    if(!wordNamespaces.has(tag.uri)||!body)return;
    if(tag.local==='t')text=false;
    if(tag.local==='r'&&run){
      const text=pieces.slice(run.start).join('');
      if(text&&runCount++<3_000)runs.push({text,...run.style});
      else if(text)skipRuns=true;
      run=undefined;
    }
    if(tag.local==='p'){
      if(!tableDepth&&paragraphDepth>0&&--paragraphDepth===0){
        const text=previewPiece(paragraphStart);
        if(text){
          const rich=!skipRuns&&runs.some(item=>Object.keys(item).length>1)&&runs.map(item=>item.text).join('').trim()===text;
          if(rich){
            // The plain preview trims only the outer whitespace of each paragraph.
            const first=runs.find(item=>item.text.trim());
            const last=runs.findLast(item=>item.text.trim());
            if(first&&last){
              runs=runs.slice(runs.indexOf(first),runs.lastIndexOf(last)+1);
              first.text=first.text.trimStart();last.text=last.text.trimEnd();
            }
          }
          blocks.push({type:'paragraph',text,...layout,...(rich?{runs}:{})});
        }
      }
      pieces.push('\n');
    }
    if(tag.local==='tc'&&tableDepth===1&&cell){
      const text=previewPiece(cell.start,true);
      if(text!==undefined)row?.push({text,columns:cell.columns});
      cell=undefined;
    }
    if(tag.local==='tr'&&tableDepth===1){
      if(row?.length)table?.push(row);
      row=undefined;
    }
    if(tag.local==='tbl'&&tableDepth>0&&--tableDepth===0){
      if(table?.length)blocks.push({type:'table',rows:table});
      table=undefined;row=undefined;cell=undefined;
    }
    if(tag.local==='body')body=false;
  });
  parser.write(new TextDecoder(encoding,{fatal:true}).decode(xml)).close();
  const plain = pieces.join('').replace(/\n{3,}/g,'\n\n').trim();
  if(!plain)throw new DocumentError('document_text_missing');
  return {...clipDocumentText(plain),kind:'docx',pages:null,readPages:null,blocks,previewTruncated};
}

const {kind,bytes,allowScannedPdf}=workerData as {kind:DocumentKind;bytes:Uint8Array;allowScannedPdf:boolean};
try {
  const document = await (kind==='pdf'?pdf(bytes,allowScannedPdf):docx(bytes));
  parentPort!.postMessage({document});
} catch (e) {
  parentPort!.postMessage({error:e instanceof DocumentError?e.message:'document_invalid'});
}
