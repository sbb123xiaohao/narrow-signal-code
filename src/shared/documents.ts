export const documentLimit = 16 * 1024 * 1024;
export const documentTextLimit = 128 * 1024;
export const documentPageLimit = 100;
export type DocumentKind = 'pdf' | 'docx';
export interface PdfTextPage { number:number; text:string }
export interface WordCell { text:string; columns:number }
export interface WordRun {text:string;bold?:boolean;italic?:boolean;underline?:boolean;size?:number;color?:string}
export interface WordParagraph {
  type:'paragraph';text:string;runs?:WordRun[];heading?:number;align?:'left'|'center'|'right'|'justify';pageBefore?:boolean;
  before?:number;after?:number;indent?:number
}
export type WordBlock = WordParagraph | {type:'table';rows:WordCell[][]};
interface DocumentContent {
  text: string;
  truncated: boolean;
}
export interface PdfText extends DocumentContent {
  kind:'pdf'; pages:number; readPages:number; pageTexts:PdfTextPage[];
}
export interface WordText extends DocumentContent {
  kind:'docx'; pages:null; readPages:null; blocks:WordBlock[]; previewTruncated:boolean;
}
export type DocumentText=PdfText|WordText;

export const pdfHeading=(number:number)=>'[PDF page '+number+']\n';
export function selectedPdfText(pages:readonly PdfTextPage[],selection?:ReadonlySet<number>) {
  return pages.filter(page=>page.text&&(!selection||selection.has(page.number)))
    .map(page=>pdfHeading(page.number)+page.text).join('\n\n');
}

const encoder=new TextEncoder(),decoder=new TextDecoder();
export function clipDocumentText(text:string,limit=documentTextLimit) {
  const bytes=encoder.encode(text);
  if(bytes.length<=limit)return {text,truncated:false};
  let end=Math.max(0,limit);
  while((bytes[end]&0xc0)===0x80)end--;
  return {text:decoder.decode(bytes.subarray(0,end)),truncated:true};
}
