import { createHash, createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const [archive,output,...platformFiles]=process.argv.slice(2);
const version=JSON.parse(fs.readFileSync(new URL('../package.json',import.meta.url),'utf8')).version;
const signingKey=process.env.NUVORA_RELEASE_SIGNING_KEY_FILE;
const source='narrow-signal-code-'+version+'-complete.zip';
if(!archive||path.basename(archive)!==source||!output||!signingKey)
  throw Error('NUVORA_RELEASE_SIGNING_KEY_FILE=private.pem npm run release:stage -- release/'+source+' release/feed [desktop files]');
const secret=createPrivateKey(fs.readFileSync(signingKey));
if(secret.asymmetricKeyType!=='ed25519')throw Error('Use an Ed25519 release signing key.');
const publicKey=createPublicKey(secret);
const pem=publicKey.export({type:'spki',format:'pem'}).toString();
const names=new Set();
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const stage=path.resolve(output);
fs.mkdirSync(stage,{recursive:true});

function publish(name,bytes,immutable=false) {
  const dest=path.join(stage,name), temp=path.join(stage,'.'+randomUUID()+'.tmp');
  try{
    fs.writeFileSync(temp,bytes,{flag:'wx',mode:0o644,flush:true});
    if(immutable){
      try {fs.linkSync(temp,dest);}
      catch(error){
        if(error.code!=='EEXIST'||!fs.lstatSync(dest).isFile()||!fs.readFileSync(dest).equals(Buffer.from(bytes)))throw error;
      }
    }else fs.renameSync(temp,dest);
  }finally{fs.rmSync(temp,{force:true});}
}

const manifestFile=path.join(stage,'manifest.json');
if(fs.existsSync(manifestFile)){
  const {payload,signature}=JSON.parse(fs.readFileSync(manifestFile,'utf8'));
  const previous=Buffer.from(payload,'base64');
  if(!verify(null,previous,publicKey,Buffer.from(signature,'base64')))throw Error('Use the current feed signing key or stage a new feed.');
  const old=JSON.parse(previous.toString('utf8')).version.split('.').map(Number);
  const next=version.split('.').map(Number);
  const first=next.findIndex((value,index)=>value!==old[index]);
  if(first>=0&&next[first]<old[first])throw Error('The staged feed already contains a newer version.');
}
const files=[archive,...platformFiles].map(file=>{
  const name=path.basename(file),stat=fs.lstatSync(file);
  if(!/^[A-Za-z0-9][A-Za-z0-9._ -]{0,149}$/.test(name)||!name.includes(version)||names.has(name)||
     !stat.isFile()||stat.size<100||stat.size>(name===source?64:1024)*1024*1024)throw Error('Invalid release file '+name);
  names.add(name);
  return {name,file};
});
publish('release-public.pem',pem,true);
const checks=[];
let sourceMetadata;
for(const {name,file} of files){
  const bytes=fs.readFileSync(file);
  const sha256=digest(bytes);
  if(name===source)sourceMetadata={sha256,size:bytes.length};
  publish(name,bytes,true);
  checks.push(sha256+'  '+name);
}
const payload=Buffer.from(JSON.stringify({format:1,version,archive:source,...sourceMetadata}));
publish('SHA256SUMS-'+version,checks.join('\n')+'\n',true);
publish('manifest.json',JSON.stringify({payload:payload.toString('base64'),signature:sign(null,payload,secret).toString('base64')})+'\n');
console.log(path.join(stage,'manifest.json'));
