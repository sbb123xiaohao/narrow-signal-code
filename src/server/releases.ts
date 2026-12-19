import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fromBuffer } from 'yauzl';
import type { Entry, ZipFile } from 'yauzl';
import { Problem } from '../shared/contracts.js';
import { durableJson, fileDigest, syncDirectory } from './durable.js';

export interface ReleaseStatus {
  configured: boolean; automatic: boolean; bundled: string; current: string;
  available?: string; staged?: string; failed?: string; checked?: number; canRollback: boolean;
  publicReleases?: boolean;
}
type Envelope = { payload: string; signature: string };
type Manifest = { format: 1; version: string; archive: string; sha256: string; size: number };
export type Receipt = { id: string; version: string; envelope: Envelope };
export type Selection = { id:string; receipt: Receipt | null; mode: 'update'|'rollback'|'recover' };
type State = { active?: Receipt; previous?: Receipt | null; staged?: Receipt; failed?: string; attempt?: Selection; settled?:string };

const maxZip = 64 * 1024 * 1024, maxFiles = 8_000, maxExpanded = 192 * 1024 * 1024;
const ver = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/;
const digest = /^[0-9a-f]{64}$/;
const secureError = () => new Problem(502, 'update_verification');
const base64 = (value: unknown, max: number) => typeof value==='string' && value.length>0 &&
  value.length<=max && /^[A-Za-z0-9+/]+={0,2}$/.test(value) && value.length%4===0;

function newer(a: string, b: string) {
  const target = a.split('.').map(Number), baseline = b.split('.').map(Number);
  for (const [index, part] of target.entries()) {
    if (part!==baseline[index]) return part>baseline[index];
  }
  return false;
}

function https(value: string | URL, permitLoopback: boolean) {
  const url = new URL(value);
  const local = permitLoopback && url.protocol==='http:' && url.hostname==='127.0.0.1';
  if (url.protocol!=='https:'&&!local || url.username || url.password || url.hash) throw secureError();
  return url;
}

function verifyManifest(value: unknown, key: KeyObject, feed: URL, allowLoopback: boolean) {
  if (!value || typeof value!=='object') throw secureError();
  const envelope = value as Envelope;
  if (!base64(envelope.payload,8_192) || !base64(envelope.signature,128)) throw secureError();
  const signature = Buffer.from(envelope.signature,'base64'), payload = Buffer.from(envelope.payload,'base64');
  if (signature.length!==64 || !verify(null,payload,key,signature)) throw secureError();
  let manifest: Manifest;
  try { manifest = JSON.parse(payload.toString('utf8')); }
  catch { throw secureError(); }
  if (manifest?.format!==1 || !ver.test(manifest.version) || !digest.test(manifest.sha256) ||
      typeof manifest.archive!=='string' || !manifest.archive || manifest.archive.length>1024 ||
      !Number.isSafeInteger(manifest.size) || manifest.size<100 || manifest.size>maxZip) throw secureError();
  const url = https(new URL(manifest.archive,feed),allowLoopback);
  if (url.origin!==feed.origin) throw secureError();
  const receipt = { id:manifest.version+'-'+manifest.sha256,version:manifest.version,envelope };
  return { manifest, receipt, url };
}

async function retrieve(url: URL, max: number, ms: number, upstream: typeof fetch) {
  try {
    const response = await upstream(url,{redirect:'error',signal:AbortSignal.timeout(ms)});
    if (!response.ok || !response.body || Number(response.headers.get('content-length'))>max) {
      await response.body?.cancel();
      throw secureError();
    }
    const stream = response.body.getReader(), chunks: Buffer[] = [];
    let size = 0;
    try {
      for (;;) {
        const {value,done} = await stream.read();
        if (done) break;
        size += value.length;
        if (size>max) throw secureError();
        chunks.push(Buffer.from(value));
      }
    } finally { await stream.cancel().catch(()=>{}); stream.releaseLock(); }
    return Buffer.concat(chunks,size);
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem(502,'update_unavailable');
  }
}

// Public release metadata is informational. It never produces a receipt,
// selects a download URL, or enters the verified installation path.
export async function latestPublicVersion(endpoint:URL, current:string, upstream:typeof fetch=fetch) {
  try {
    const bytes=await retrieve(endpoint,512*1024,12_000,upstream);
    const info=JSON.parse(bytes.toString('utf8'));
    const version=typeof info?.tag_name==='string' ? info.tag_name.replace(/^v/,'') : '';
    if(info?.draft===false && info.prerelease===false && ver.test(version))
      return newer(version,current)?version:undefined;
  } catch { /* keep endpoint details out of the UI */ }
  throw new Problem(502,'update_unavailable');
}

type FileProof={size:number;sha256:string};
type ReleaseProof={files:Map<string,FileProof>;directories:Set<string>;schema:number};
const sourceArchive='dist/public/nuvora-source.zip';

async function archiveProof(bytes:Buffer,version:string,dir?:string):Promise<ReleaseProof>{
  const zip = await new Promise<ZipFile>((resolve,reject) => {
    fromBuffer(bytes,{lazyEntries:true,strictFileNames:true,validateEntrySizes:true},(error,result) =>
      error?reject(error):resolve(result));
  });
  const seen=new Set<string>(),files=new Map<string,FileProof>();
  const directories=new Set<string>(['dist','dist/public']);
  const metadata:Buffer[]=[];
  let expanded=0;
  let packageName: string | undefined;
  async function checkEntry(entry:Entry){
    const root=entry.fileName.match(/^(narrow-signal-code|nuvora-code)\//)?.[1];
    if(!root||(packageName&&packageName!==root))throw secureError();
    packageName=root;
    const relative=entry.fileName.slice(root.length+1);
    if(relative===entry.fileName||relative.split('/').some(name=>name==='..'||name==='.')||
      !/^[a-zA-Z0-9_.+@/-]+$/.test(relative)||/(^|\/)[^/]*\.(\/|$)/.test(relative)||
      /(^|\/)(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|\/|$)/i.test(relative))throw secureError();
    if(relative.endsWith('/'))return;
    if(relative!=='package.json'&&!relative.startsWith('dist/'))return;
    const key=relative.toLowerCase();
    const type=(entry.externalFileAttributes>>>16)&0o170000;
    if(key===sourceArchive||seen.has(key)||(type&&type!==0o100000)||entry.isEncrypted())throw secureError();
    seen.add(key);
    expanded+=entry.uncompressedSize;
    if(expanded>maxExpanded||relative==='package.json'&&entry.uncompressedSize>128_000)throw secureError();
    for(let parent=path.posix.dirname(relative);parent!=='.';parent=path.posix.dirname(parent))directories.add(parent);
    const file=dir?path.join(dir,relative):undefined;
    if(file)await fsp.mkdir(path.dirname(file),{recursive:true,mode:0o700});
    const stream=await new Promise<NodeJS.ReadableStream>((resolve,reject)=>zip.openReadStream(entry,(error,source)=>
      error?reject(error):resolve(source)));
    const hash=createHash('sha256');
    let size=0;
    async function* chunks(){
      for await(const chunk of stream){
        const bytes=Buffer.from(chunk);
        size+=bytes.length;
        hash.update(bytes);
        if(relative==='package.json')metadata.push(bytes);
        yield bytes;
      }
    }
    if(file)await pipeline(chunks(),fs.createWriteStream(file,{mode:0o600,flags:'wx',flush:true}));
    else for await(const _ of chunks()){ /* Hash the signed archive without unpacking it. */ }
    if(size!==entry.uncompressedSize)throw secureError();
    files.set(relative,{size,sha256:hash.digest('hex')});
  }
  try {
    if(zip.entryCount>maxFiles)throw secureError();
    await new Promise<void>((resolve,reject)=>{
      zip.once('error',reject);
      zip.once('end',resolve);
      zip.on('entry',entry=>void checkEntry(entry).then(()=>zip.readEntry(),reject));
      zip.readEntry();
    });
    const pkg=JSON.parse(Buffer.concat(metadata).toString('utf8'));
    if(pkg.name!==packageName||pkg.version!==version||pkg.type!=='module')throw secureError();
    const schema=pkg.nuvoraWorkspaceSchema??0;
    if(!Number.isSafeInteger(schema)||schema<0)throw secureError();
    for(const required of ['desktop/application.js','server/http.js','sync/service.js','shared/version.js','public/index.html','public/admin.js']){
      if(!files.has('dist/'+required))throw secureError();
    }
    if(dir)await fsp.writeFile(path.join(dir,sourceArchive),bytes,{mode:0o600,flush:true});
    else files.set(sourceArchive,{size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
    return {files,directories,schema};
  } finally {zip.close();}
}

function checkInstalled(dir:string,proof:ReleaseProof){
  let checked=0;
  function walk(folder:string,relative:string) {
    if(!fs.lstatSync(folder).isDirectory())throw secureError();
    const rows=fs.readdirSync(folder,{withFileTypes:true});
    for(const entry of rows){
      const label=relative?relative+'/'+entry.name:entry.name;
      const full=path.join(folder,entry.name);
      if(entry.isDirectory()&&proof.directories.has(label)){walk(full,label);continue;}
      const expected=proof.files.get(label);
      if(!entry.isFile()||!expected||fs.lstatSync(full).size!==expected.size||
        fileDigest(full).sha256!==expected.sha256)throw secureError();
      checked++;
    }
  }
  walk(dir,'');
  return checked===proof.files.size;
}

interface Options {
  dir: string; bundled: string; feed?: string; publicKey?: string; automatic?: boolean;
  allowLoopback?: boolean; upstream?: typeof fetch;
}
export function updateOptions(dir: string, bundled: string, prefix: 'NUVORA_UPDATE_'|'NUVORA_SYNC_UPDATE_'): Options {
  const settings = path.join(dir,'settings.json');
  let configured:{feed?:string;publicKey?:string;automatic?:boolean}={};
  try{
    const info=fs.lstatSync(settings);
    if(info.isFile()&&info.size<=16_384)configured=JSON.parse(fs.readFileSync(settings,'utf8'))??{};
  }catch{/* The update feed can also be configured through environment variables. */}
  const keyFile = process.env[prefix+'PUBLIC_KEY_FILE'];
  let publicKey = process.env[prefix+'PUBLIC_KEY']??configured.publicKey;
  if (keyFile) {
    try { if (fs.statSync(keyFile).size <= 8_192) publicKey=fs.readFileSync(keyFile,'utf8'); }
    catch { publicKey=undefined; }
  }
  return { dir,bundled,feed:process.env[prefix+'FEED']??configured.feed,publicKey,
    automatic:process.env[prefix+'AUTO']===undefined?configured.automatic===true:process.env[prefix+'AUTO']==='1' };
}

export class ReleaseManager {
  readonly dir: string;
  private readonly options: Options;
  private readonly key?: KeyObject;
  private readonly feed?: URL;
  private available?: Receipt;
  private readonly proofs=new Map<string,ReleaseProof>();
  private checked?: number;
  private fetching = false;

  constructor(options: Options) {
    this.options=options; this.dir=options.dir;
    if (options.feed && options.publicKey) {
      try {
        const key=createPublicKey(options.publicKey);
        if (key.asymmetricKeyType!=='ed25519') throw secureError();
        this.feed=https(options.feed,Boolean(options.allowLoopback)); this.key=key;
      } catch { /* A configured release needs a valid endpoint and Ed25519 public key. */ }
    }
  }

  private get stateFile() { return path.join(this.dir,'releases.json'); }
  private read():State {
    try {
      const info=fs.lstatSync(this.stateFile);
      if (!info.isFile()||info.size>128_000) return {};
      const data=JSON.parse(fs.readFileSync(this.stateFile,'utf8'));
      return data && typeof data==='object' && !Array.isArray(data) ? data : {};
    } catch { return {}; }
  }
  private write(state:State) { durableJson(this.stateFile,state); }
  private signed(receipt?:Receipt|null) {
    if(!receipt||!this.key||!this.feed||!ver.test(receipt.version)||!newer(receipt.version,this.options.bundled))return;
    try{
      const signed=verifyManifest(receipt.envelope,this.key,this.feed,Boolean(this.options.allowLoopback));
      if(signed.receipt.id===receipt.id&&signed.receipt.version===receipt.version)return signed;
    }catch{/* Ignore an invalid release record. */}
  }
  private accepted(receipt?:Receipt|null) {
    const signed=this.signed(receipt);
    if(!signed)return;
    try{
      const proof=this.proofs.get(signed.receipt.id);
      if(proof&&checkInstalled(this.location(signed.receipt),proof))return signed.receipt;
    }catch{/* Missing, replaced or damaged files make the release unusable. */}
  }
  async validateInstalled() {
    const {active,previous,staged}=this.read();
    for(const receipt of [active,previous,staged]){
      const signed=this.signed(receipt);
      if(!signed||this.proofs.has(signed.receipt.id))continue;
      try{
        const dir=this.location(signed.receipt);
        if(!fs.lstatSync(dir).isDirectory()||!fs.lstatSync(path.join(dir,'dist','public')).isDirectory()||
          !fs.lstatSync(path.join(dir,'dist')).isDirectory())continue;
        const archive=path.join(dir,sourceArchive);
        const stat=fs.lstatSync(archive);
        if(!stat.isFile()||stat.size!==signed.manifest.size)continue;
        const bytes=await fsp.readFile(archive);
        if(bytes.length!==signed.manifest.size||createHash('sha256').update(bytes).digest('hex')!==signed.manifest.sha256)continue;
        const proof=await archiveProof(bytes,signed.receipt.version);
        this.proofs.set(signed.receipt.id,proof);
      }catch{/* There is no trusted file proof for this release. */}
    }
  }
  location(receipt: Receipt) {
    const [major,minor,rest]=receipt.id.split('.',3);
    const [patch,hash]=rest?.split('-')??[];
    if (!hash || !digest.test(hash) || !ver.test([major,minor,patch].join('.')) ||
      receipt.id!==receipt.version+'-'+hash) throw secureError();
    return path.join(this.dir,'versions',receipt.id);
  }
  installed() { return this.accepted(this.read().active); }
  previous() { return this.accepted(this.read().previous); }
  brokenActive() {
    const receipt=this.read().active;
    return Boolean(this.signed(receipt)&&!this.accepted(receipt));
  }
  schemaFor(receipt:Receipt) {
    const proof=this.proofs.get(receipt.id);
    if(!proof||!this.accepted(receipt))throw secureError();
    return proof.schema;
  }
  recoverActive(replacement?:Receipt) {
    const state=this.read();
    if(replacement&&!this.accepted(replacement))throw secureError();
    this.write({...state,active:replacement,previous:replacement?null:undefined,failed:state.active?.id??state.failed});
  }
  status():ReleaseStatus {
    const state=this.read(), current=this.accepted(state.active)?.version??this.options.bundled;
    const staged=this.accepted(state.staged);
    return {
      configured:Boolean(this.key&&this.feed),automatic:Boolean(this.options.automatic),bundled:this.options.bundled,current,
      available:this.available&&newer(this.available.version,current)?this.available.version:undefined,
      staged:staged?.version,failed:state.failed?.split('-')[0],checked:this.checked,
      canRollback:current!==this.options.bundled&&(state.previous===null||Boolean(this.accepted(state.previous))),
    };
  }
  private async remote() {
    if (!this.key||!this.feed) throw new Problem(409,'update_configuration');
    const fetcher=this.options.upstream??fetch;
    const bytes=await retrieve(this.feed,16_384,12_000,fetcher);
    let value:unknown;
    try { value=JSON.parse(bytes.toString('utf8')); }
    catch { throw secureError(); }
    const verified=verifyManifest(value,this.key,this.feed,Boolean(this.options.allowLoopback));
    this.checked=Date.now();
    const active=this.installed()?.version??this.options.bundled;
    this.available=newer(verified.manifest.version,active)?verified.receipt:undefined;
    return verified;
  }
  async check() { await this.remote(); return this.status(); }
  async download(explicit=true) {
    if (this.fetching||this.read().attempt) throw new Problem(409,'update_busy');
    this.fetching=true;
    try {
      const {manifest,receipt,url}=await this.remote(), state=this.read();
      if (!this.available || !explicit&&state.failed===receipt.id) return this.status();
      if (this.accepted(state.staged)?.id===receipt.id) return this.status();
      const bytes=await retrieve(url,manifest.size,60_000,this.options.upstream??fetch);
      if (bytes.length!==manifest.size || createHash('sha256').update(bytes).digest('hex')!==manifest.sha256) throw secureError();
      const destination=this.location(receipt);
      await fsp.mkdir(path.dirname(destination),{recursive:true,mode:0o700});
      const temporary=await fsp.mkdtemp(path.join(path.dirname(destination),'.unpack-'));
      try {
        const proof=await archiveProof(bytes,manifest.version,temporary);
        proof.files.set(sourceArchive,{size:bytes.length,sha256:manifest.sha256});
        this.proofs.set(receipt.id,proof);
        if(!this.accepted(receipt)){
          if(fs.lstatSync(destination,{throwIfNoEntry:false}))
            await fsp.rename(destination,destination+'.damaged-'+randomUUID());
          await fsp.rename(temporary,destination);
          syncDirectory(path.dirname(destination));
        }
        if(!this.accepted(receipt))throw secureError();
      } catch { throw secureError(); }
      finally { await fsp.rm(temporary,{recursive:true,force:true}); }
      const updated=this.read();
      this.write({...updated,staged:receipt,failed:undefined});
      return this.status();
    } finally { this.fetching=false; }
  }

  interrupted() { return this.read().attempt; }
  settled(id:string) { return this.read().settled===id; }
  request(mode: 'update'|'rollback') {
    const state=this.read();
    if (state.attempt||this.fetching) throw new Problem(409,'update_busy');
    const active=this.accepted(state.active);
    const receipt=mode==='rollback'&&state.previous===null?null:this.accepted(mode==='rollback'?state.previous:state.staged);
    if (receipt===undefined || mode==='rollback'&&!active ||
        mode==='update'&&(!receipt||!newer(receipt.version,active?.version??this.options.bundled)))
      throw new Problem(409,'update_missing');
    const attempt:Selection={id:randomUUID(),receipt,mode};
    this.write({...state,attempt});
    return attempt;
  }
  requestRecovery(receipt?:Receipt) {
    const state=this.read();
    if(state.attempt||this.fetching)throw new Problem(409,'update_busy');
    if(receipt&&!this.accepted(receipt))throw secureError();
    const attempt:Selection={id:randomUUID(),receipt:receipt??null,mode:'recover'};
    this.write({...state,attempt});
    return attempt;
  }
  complete() {
    const state=this.read(), attempt=state.attempt;
    if (!attempt) return;
    const old=this.accepted(state.active);
    this.write({ active:attempt.receipt??undefined,
      previous:attempt.mode==='update'?old??null:attempt.mode==='recover'&&attempt.receipt?null:undefined,
      failed:attempt.mode==='update'?undefined:state.active?.id,settled:attempt.id });
  }
  reject() {
    const state=this.read();
    this.write({...state,attempt:undefined,staged:undefined,failed:state.attempt?.receipt?.id??state.failed,
      settled:state.attempt?.id??state.settled});
  }
  async automatic() {
    if (this.status().configured && this.options.automatic) await this.download(false);
  }
}
