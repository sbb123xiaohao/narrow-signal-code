import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fromBuffer } from 'yauzl';
import type { Entry, ZipFile } from 'yauzl';
import { SaxesParser } from 'saxes';
import { Problem } from '../shared/contracts.js';

const limit = 32 * 1024 * 1024;
const blockedField = /\b(?:DDE(?:AUTO)?|INCLUDETEXT|INCLUDEPICTURE|LINK|IMPORT|DATABASE)\b/i;
const unsafe = () => new Problem(415, 'word_layout_external');

function validateXml(buffer: Buffer, relationships: boolean) {
  const encoding = buffer[0] === 255 && buffer[1] === 254 ? 'utf-16le' :
    buffer[0] === 254 && buffer[1] === 255 ? 'utf-16be' : 'utf-8';
  const parser = new SaxesParser({ xmlns: true });
  let instructions = '', instruction = false;
  parser.on('doctype', () => { throw unsafe(); });
  parser.on('opentag', tag => {
    if (relationships && tag.local === 'Relationship') {
      const values = Object.fromEntries(Object.values(tag.attributes).map(attr => [attr.local, attr.value]));
      if (values.TargetMode?.toLowerCase() === 'external' || /^(?:[a-z][a-z0-9+.-]*:|[\\/]{2})/i.test(values.Target ?? '')) throw unsafe();
    }
    if (tag.local === 'fldChar') instructions += ' ';
    if (tag.local === 'instrText') instruction = true;
    if (tag.local === 'fldSimple' && Object.values(tag.attributes).some(attr => attr.local === 'instr' && blockedField.test(attr.value))) {
      throw unsafe();
    }
  });
  parser.on('text', value => { if (instruction) instructions += value; });
  parser.on('cdata', value => { if (instruction) instructions += value; });
  parser.on('closetag', tag => {
    if (tag.local === 'instrText') instruction = false;
    if (tag.local === 'p') instructions += ' ';
  });
  parser.write(new TextDecoder(encoding, { fatal: true }).decode(buffer)).close();
  if (blockedField.test(instructions)) throw unsafe();
}

export async function checkWordLayout(bytes: Buffer, signal: AbortSignal) {
  const zip = await new Promise<ZipFile>((resolve, reject) => fromBuffer(bytes,
    { lazyEntries: true, strictFileNames: true, validateEntrySizes: true }, (error, file) => error ? reject(error) : resolve(file)));
  let bytesExpanded = 0;
  const paths = new Set<string>();
  async function check(entry: Entry) {
    signal.throwIfAborted();
    const label = entry.fileName.toLowerCase();
    const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
    if (paths.has(label) || entry.isEncrypted() || mode === 0o120000 ||
        /(?:^|\/)(?:vbaproject[^/]*|activex|embeddings|customui|externallinks)(?:\/|$)/i.test(label)) throw unsafe();
    paths.add(label);
    bytesExpanded += entry.uncompressedSize;
    if (bytesExpanded > 96 * 1024 * 1024) throw new Problem(413, 'document_large');
    if (!/\.(?:xml|rels)$/i.test(label)) return;
    if (entry.uncompressedSize > 8 * 1024 * 1024) throw new Problem(413, 'document_large');
    const stream = await new Promise<NodeJS.ReadableStream>((resolve, reject) => zip.openReadStream(entry,
      (error, value) => error ? reject(error) : resolve(value)));
    const chunks: Buffer[] = [];
    for await (const value of stream) {
      signal.throwIfAborted();
      chunks.push(Buffer.from(value));
    }
    validateXml(Buffer.concat(chunks), label.endsWith('.rels'));
  }
  try {
    if (zip.entryCount > 1500) throw new Problem(413, 'document_large');
    await new Promise<void>((resolve, reject) => {
      zip.once('error', reject);
      zip.once('end', resolve);
      zip.on('entry', entry => void check(entry).then(() => zip.readEntry(), reject));
      zip.readEntry();
    });
    if (!paths.has('word/document.xml') || !paths.has('[content_types].xml') || !paths.has('_rels/.rels')) {
      throw new Problem(415, 'document_invalid');
    }
  } finally { zip.close(); }
}

const preferences = '<?xml version="1.0" encoding="UTF-8"?>' +
  '<oor:items xmlns:oor="http://openoffice.org/2001/registry">' +
  '<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>' +
  '<item oor:path="/org.openoffice.Office.Writer/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>2</value></prop></item>' +
  '</oor:items>';

function executable() {
  const selected = process.env.NUVORA_SOFFICE?.trim();
  if (selected) {
    if (!path.isAbsolute(selected)) throw new Problem(503, 'word_layout_missing');
    return selected;
  }
  if (process.platform === 'darwin') return '/Applications/LibreOffice.app/Contents/MacOS/soffice';
  if (process.platform === 'win32') return path.join(process.env.ProgramFiles || 'C:\\Program Files', 'LibreOffice', 'program', 'soffice.com');
  return 'soffice';
}

function rendererEnvironment() {
  const allowed = /^(?:PATH|HOME|USERPROFILE|SYSTEMROOT|WINDIR|PROGRAMFILES(?:\(X86\))?|TMPDIR|TEMP|TMP|LANG|LANGUAGE|LC_[A-Z_]+)$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([key])=>allowed.test(key)));
}

let rendering = false;
export async function renderWord(bytes: Buffer, signal: AbortSignal): Promise<Buffer> {
  if (rendering) throw new Problem(429, 'word_layout_busy');
  rendering = true;
  let directory: string | undefined;
  try {
    try { await checkWordLayout(bytes, signal); }
    catch (error) { if (error instanceof Problem) throw error; throw new Problem(415, 'document_invalid'); }
    signal.throwIfAborted();
    directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'nuvora-word-'));
    const profile = path.join(directory, 'profile');
    const input = path.join(directory, 'document.docx');
    await fsp.mkdir(path.join(profile, 'user'), { recursive: true });
    await Promise.all([
      fsp.writeFile(input, bytes, { mode: 0o600 }),
      fsp.writeFile(path.join(profile, 'user', 'registrymodifications.xcu'), preferences, { mode: 0o600 }),
    ]);
    const args = ['-env:UserInstallation=' + pathToFileURL(profile).href, '--headless', '--nologo', '--nodefault',
      '--nofirststartwizard', '--norestore', '--convert-to', 'pdf:writer_pdf_Export:{"ExportFormFields":{"type":"boolean","value":"false"}}',
      '--outdir', directory, input];
    await new Promise<void>((resolve, reject) => execFile(executable(), args,
      { cwd: directory, env:rendererEnvironment(), timeout: 30_000, killSignal: 'SIGKILL', signal, windowsHide: true, maxBuffer: 64 * 1024 },
      error => error ? reject(new Problem(signal.aborted ? 408 : error.code === 'ENOENT' ? 503 : 422,
        signal.aborted ? 'cancelled' : error.code === 'ENOENT' ? 'word_layout_missing' : 'word_layout_failed')) : resolve()));
    const file = path.join(directory, 'document.pdf');
    const info = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!info?.isFile() || !info.size) throw new Problem(422, 'word_layout_failed');
    if (info.size > limit) throw new Problem(413, 'document_large');
    const pdf = await fsp.readFile(file);
    if (!pdf.subarray(0, 5).equals(Buffer.from('%PDF-'))) throw new Problem(422, 'word_layout_failed');
    return pdf;
  } finally {
    if (directory) await fsp.rm(directory, { recursive: true, force: true }).catch(() => {});
    rendering = false;
  }
}
