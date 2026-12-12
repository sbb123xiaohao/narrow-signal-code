import { spawn } from 'node:child_process';
import path from 'node:path';
import { startServer } from './http.js';
import { version } from '../shared/version.js';
import { scheduleTick,workspaceHome } from './schedule-tick.js';
const args=process.argv.slice(2);
if(args.includes('--help')) {
  console.log('Narrow Signal '+version+'\nnode dist/server/cli.js [--root PROJECT] [--port 4178] [--data DATA_DIR] [--open]\nReopens the last selected project, or asks you to choose a folder.'); process.exit(0);
}
function value(flag:string) {const i=args.indexOf(flag);if(i<0)return undefined;if(!args[i+1]||args[i+1].startsWith('--'))throw Error('Missing value for '+flag);return args[i+1];}
try {
  const root=value('--root'),dir=value('--data');const port=Number(value('--port')??4178);
  if(!Number.isInteger(port)||port<0||port>65535)throw Error('Invalid port');
  if(args.includes('--schedule-tick')){
    await scheduleTick(dir?path.resolve(dir):workspaceHome());
  } else {
  const app=await startServer({root:root?path.resolve(root):undefined,dir:dir?path.resolve(dir):undefined,port});
  console.log('Narrow Signal  '+app.address+'\nCtrl+C to stop.');
  if(args.includes('--open')) {
    const cmd=process.platform==='win32'?'rundll32.exe':process.platform==='darwin'?'open':'xdg-open';
    const params=process.platform==='win32'?['url.dll,FileProtocolHandler',app.address]:[app.address];
    const child=spawn(cmd,params,{detached:true,stdio:'ignore'});child.on('error',()=>console.log('Open '+app.address+' in your browser.'));child.unref();
  }
  let closing=false;
  const close=()=>{if(!closing){closing=true;void app.close();}};
  process.once('SIGINT',close);process.once('SIGTERM',close);
  }
} catch(e) {console.error(e instanceof Error?e.message:'Startup failed');process.exitCode=1;}
