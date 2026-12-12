import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require=createRequire(import.meta.url);
const platform=process.platform;
const args=process.argv.slice(2);
const exists=name=>Boolean(process.env[name]?.trim());
if(args.some(arg=>!['--x64','--arm64','--universal'].includes(arg)))
  throw Error('Choose an architecture with --x64, --arm64 or --universal.');
let options, script;
if(platform==='darwin'){
  const auth=[['APPLE_API_KEY','APPLE_API_KEY_ID','APPLE_API_ISSUER'],['APPLE_ID','APPLE_APP_SPECIFIC_PASSWORD','APPLE_TEAM_ID'],
    ['APPLE_KEYCHAIN','APPLE_KEYCHAIN_PROFILE']].some(group=>group.every(exists));
  if(!auth)throw Error('Configure Apple notarization credentials before building a signed DMG.');
  script=require.resolve('electron-builder/out/cli/cli.js');
  options=['--mac','dmg','--config.mac.identity=Developer ID Application','--config.mac.hardenedRuntime=true',
    '--config.mac.notarize=true','--config.forceCodeSigning=true','--publish','never'];
}else if(platform==='win32'){
  script=fileURLToPath(new URL('./package-windows.mjs',import.meta.url));
  options=['--signed'];
}else throw Error('Run the signing build on macOS for DMG or on Windows for NSIS.');
const result=spawnSync(process.execPath,[script,...options,...args],{stdio:'inherit'});
if(result.error)throw result.error;
process.exitCode=result.status??1;
