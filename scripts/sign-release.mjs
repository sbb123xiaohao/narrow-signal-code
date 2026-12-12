import { createHash, createPrivateKey, sign } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const [archive, output, version, publishedName] = process.argv.slice(2);
const keyFile=process.env.NUVORA_RELEASE_SIGNING_KEY_FILE;
if(!archive||!output||!version||!keyFile||!/^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/.test(version)){
  console.error('NUVORA_RELEASE_SIGNING_KEY_FILE=private.pem node scripts/sign-release.mjs source.zip manifest.json VERSION [archive-url]');
  process.exit(1);
}
const key=createPrivateKey(fs.readFileSync(keyFile));
if(key.asymmetricKeyType!=='ed25519')throw Error('An Ed25519 signing key is required.');
const bytes=fs.readFileSync(archive);
if(bytes.length<100||bytes.length>64*1024*1024)throw Error('Release outside the supported archive size.');
const payload=Buffer.from(JSON.stringify({format:1,version,archive:publishedName??path.basename(archive),
  sha256:createHash('sha256').update(bytes).digest('hex'),size:bytes.length}));
fs.writeFileSync(output,JSON.stringify({payload:payload.toString('base64'),signature:sign(null,payload,key).toString('base64')})+'\n',{flag:'wx'});
