import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {crc32,deflateRawSync} from 'node:zlib';
const root=fileURLToPath(new URL('../../',import.meta.url));
const folders=['src','static','scripts','windows','tests','docs/examples','docs/licenses','docs/releases','dist','mobile/android/app/src/main','mobile/ios/NuvoraMobile'];
const single=['docs/advanced.md','docs/plugins.md','docs/release.md','docs/sync.md','docs/theme-variables.md','docs/titlebar-api.md',
  '.gitignore','package.json','package-lock.json','tsconfig.json','vite.config.ts','README.md','AGENTS.md','LICENSE','Start-Windows.cmd','Start.command',
  'mobile/README.md','mobile/android/settings.gradle','mobile/android/build.gradle','mobile/android/app/build.gradle',
  'mobile/ios/NuvoraMobile.xcodeproj/project.pbxproj',
  'mobile/ios/NuvoraMobile.xcodeproj/xcshareddata/xcschemes/NuvoraMobile.xcscheme','.github/workflows/native-validation.yml'];
// A fixed release tree keeps user projects, configuration and databases out of downloads.
export function sourceKit():Buffer {
  const names:string[]=[];
  function walk(relative:string){
    const stat=fs.lstatSync(path.join(root,relative),{throwIfNoEntry:false});
    if(!stat||stat.isSymbolicLink())return;
    if(stat.isDirectory()){for(const n of fs.readdirSync(path.join(root,relative)).sort())walk(relative+'/'+n);return;}
    if(stat.isFile()&&!relative.endsWith('.log')&&!relative.endsWith('.sqlite')&&!relative.endsWith('.zip'))names.push(relative);
  }
  for(const dir of folders)walk(dir);for(const n of single)walk(n);
  const chunks:Buffer[]=[],directory:Buffer[]=[];let offset=0;
  for(const rel of names){
    const label=Buffer.from('narrow-signal-code/'+rel),src=fs.readFileSync(path.join(root,rel)),sum=crc32(src);
    const deflated=rel.endsWith('.gz') ? src : deflateRawSync(src,{level:9});
    const compressed=deflated.length<src.length ? deflated : src;
    const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(0x800,6);
    local.writeUInt16LE(compressed===src?0:8,8);local.writeUInt16LE(0x21,12);local.writeUInt32LE(sum,14);
    local.writeUInt32LE(compressed.length,18);local.writeUInt32LE(src.length,22);local.writeUInt16LE(label.length,26);
    chunks.push(local,label,compressed);
    const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50);central.writeUInt16LE(0x0314,4);
    local.copy(central,6,4,30);central.writeUInt32LE(((rel==='Start.command'?0o100755:0o100644)*65536)>>>0,38);central.writeUInt32LE(offset,42);
    directory.push(central,label);offset+=local.length+label.length+compressed.length;
  }
  const end=Buffer.alloc(22),dir=Buffer.concat(directory);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(names.length,8);end.writeUInt16LE(names.length,10);
  end.writeUInt32LE(dir.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...chunks,dir,end]);
}
