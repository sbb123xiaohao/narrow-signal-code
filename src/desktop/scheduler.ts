import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { LoginStartupStatus } from '../shared/contracts.js';

type Platform = 'win32' | 'darwin' | 'linux';
type Command = (file: string, args: string[]) => Promise<{ ok: boolean; output: string }>;
export interface NativeScheduler {
  status(): Promise<LoginStartupStatus>;
  setEnabled(enabled: boolean): Promise<LoginStartupStatus>;
}
interface Config {
  platform: Platform;
  home: string;
  data: string;
  executable: string;
  arguments: string[];
  env?: NodeJS.ProcessEnv;
  uid?: number;
}

const xml = (value: string) => value.replace(/[<>&]/g, char => ({ '<':'&lt;', '>':'&gt;', '&':'&amp;' })[char]!);
const launchArg = (value: string) => '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&') + '"';
const unitArg = (value: string) => '"' + value.replace(/["\\]/g, char => '\\' + char).replace(/%/g, '%%') + '"';
const run: Command = (file, args) => new Promise((resolve,reject) => {
  execFile(file,args,{windowsHide:true,timeout:6_000,maxBuffer:262_144,encoding:'buffer'},(error,stdout) => {
    if (error && (error.killed || typeof error.code!=='number')) { reject(error); return; }
    const wide = stdout[0]===255&&stdout[1]===254 || stdout[1]===0;
    resolve({ok:!error,output:stdout.toString(wide?'utf16le':'utf8')});
  });
});

async function read(file: string) {
  const info = await fs.lstat(file).catch(error => {
    if (error.code==='ENOENT') return;
    throw error;
  });
  if (!info) return;
  if (!info.isFile() || info.size > 65_536) throw Error('Invalid scheduler file');
  return fs.readFile(file,'utf8');
}
async function write(file: string, content?: string) {
  if (content===undefined) { await fs.rm(file,{force:true}); return; }
  await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(tmp,content,{mode:0o600,flag:'wx'});
    await fs.rename(tmp,file);
  } finally { await fs.rm(tmp,{force:true}); }
}

export function schedulerDefinition(config: Config) {
  const { platform, data, executable, home } = config;
  const env = config.env ?? {};
  const args = [...config.arguments,'--schedule-tick','--schedule-home='+data];
  if (![executable,...args,home].every(value => !/[\u0000-\u001f\u007f]/.test(value)) ||
      !(platform==='win32'?path.win32:path.posix).isAbsolute(executable)) throw Error('Invalid scheduler path');
  const id = 'dev.nuvora.code.schedule.' + createHash('sha256').update(data).digest('hex').slice(0,12);
  if (platform==='win32') return { id, args, files: [] as [string,string][],
    windowsCommand: '<Command>'+xml(executable)+'</Command>',
    windowsArguments: '<Arguments>'+xml(args.map(launchArg).join(' '))+'</Arguments>' };
  if (platform==='darwin') {
    const file=path.join(home,'Library','LaunchAgents',id+'.plist');
    const content=`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${id}</string>
<key>ProgramArguments</key><array>${[executable,...args].map(arg=>'<string>'+xml(arg)+'</string>').join('')}</array>
<key>StartInterval</key><integer>60</integer>
<key>RunAtLoad</key><true/>
<key>LimitLoadToSessionType</key><string>Aqua</string>
</dict></plist>
`;
    return {id,args,files:[[file,content]] as [string,string][]};
  }
  const configHome = env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : path.join(home,'.config');
  const unitPath = path.join(configHome,'systemd','user',id);
  const display = ['DISPLAY','WAYLAND_DISPLAY','XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS','XAUTHORITY']
    .flatMap(key => env[key] && !/[\u0000-\u001f\u007f]/.test(env[key]) ? [key+'='+env[key]] : []);
  const command = [...display,executable,...args].map(unitArg).join(' ');
  return { id,args, files: [
    [unitPath+'.service',`[Unit]\nDescription=Narrow Signal scheduled reminders and messages\n[Service]\nType=oneshot\nExecStart=:/usr/bin/env ${command}\nTimeoutStartSec=180\n`],
    [unitPath+'.timer','[Unit]\nDescription=Narrow Signal scheduler\n[Timer]\nOnCalendar=*-*-* *:*:00\nAccuracySec=5s\nPersistent=true\n[Install]\nWantedBy=timers.target\n'],
  ] as [string,string][] };
}

export function nativeScheduler(config: Config, command: Command = run): NativeScheduler {
  const definition = schedulerDefinition(config);
  const {id,files} = definition;
  const {platform} = config;
  const windows = config.env?.SystemRoot ?? 'C:\\Windows';
  const schtasks = path.win32.join(windows,'System32','schtasks.exe');
  const systemctl = (...args: string[]) => command('/usr/bin/systemctl',['--user',...args]);
  const launchctl = (...args: string[]) => command('/bin/launchctl',args);
  const domain = 'gui/' + config.uid;
  const label = domain + '/' + id;
  const task = '\\' + id;
  const ensure = (result: {ok:boolean}) => { if (!result.ok) throw Error('OS scheduler rejected the change'); };
  async function status(): Promise<LoginStartupStatus> {
    if (platform==='win32') {
      const {ok,output} = await command(schtasks,['/Query','/TN',task,'/XML']);
      const enabled = ok && !/<Enabled>\s*false\s*<\/Enabled>/i.test(
        output.match(/<Settings>[\s\S]*?<\/Settings>/i)?.[0] ?? '');
      return {supported:true,enabled,needsUpdate:enabled &&
        (!output.includes(definition.windowsCommand!) || !output.includes(definition.windowsArguments!))};
    }
    const registered = platform==='darwin' ? await launchctl('print',label) : await systemctl('is-active','--quiet',id+'.timer');
    const planned = await Promise.all(files.map(async ([file,content]) => (await read(file))===content));
    return {supported:true,enabled:registered.ok,needsUpdate:registered.ok&&!planned.every(Boolean)};
  }
  const setWindows = async (enabled: boolean) => {
    if (!enabled) {
      const existing = await command(schtasks,['/Query','/TN',task,'/XML']);
      if (existing.ok) ensure(await command(schtasks,['/Delete','/TN',task,'/F']));
      return;
    }
    const identity = await command(path.win32.join(windows,'System32','whoami.exe'),['/user','/fo','csv','/nh']);
    const sid = identity.output.match(/S-1-[0-9-]+/)?.[0];
    if (!identity.ok || !sid) throw Error('Missing scheduler user');
    const boundary = new Date(Date.now()-60_000).toISOString().slice(0,19)+'Z';
    const file = path.join(os.tmpdir(),id+'.'+randomUUID()+'.xml');
    const taskXml = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
<Triggers><TimeTrigger><Repetition><Interval>PT1M</Interval></Repetition><StartBoundary>${boundary}</StartBoundary><Enabled>true</Enabled></TimeTrigger></Triggers>
<Principals><Principal id="Owner"><UserId>${sid}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
<Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><StartWhenAvailable>true</StartWhenAvailable><ExecutionTimeLimit>PT3M</ExecutionTimeLimit></Settings>
<Actions Context="Owner"><Exec>${definition.windowsCommand}${definition.windowsArguments}</Exec></Actions></Task>`;
    try {
      await fs.writeFile(file,Buffer.from('\ufeff'+taskXml,'utf16le'),{mode:0o600,flag:'wx'});
      ensure(await command(schtasks,['/Create','/TN',task,'/XML',file,'/F']));
    } finally { await fs.rm(file,{force:true}); }
  };
  async function setFiles(enabled: boolean) {
    const prior = await status();
    const previous = await Promise.all(files.map(([file])=>read(file)));
    const apply = async (activate: boolean) => {
      if (platform==='darwin') {
        if ((await launchctl('print',label)).ok) ensure(await launchctl('bootout',label));
        if (activate) ensure(await launchctl('bootstrap',domain,files[0][0]));
      } else {
        ensure(await systemctl('daemon-reload'));
        if (activate) ensure(await systemctl('enable','--now',id+'.timer'));
        else if ((await systemctl('is-active','--quiet',id+'.timer')).ok ||
            (await systemctl('is-enabled','--quiet',id+'.timer')).ok)
          ensure(await systemctl('disable','--now',id+'.timer'));
      }
    };
    try {
      if (!enabled) await apply(false);
      for (const [file,content] of files) await write(file,enabled?content:undefined);
      if (enabled) await apply(true);
      else if (platform==='linux') ensure(await systemctl('daemon-reload'));
    } catch (error) {
      for (const [index,[file]] of files.entries()) await write(file,previous[index]).catch(()=>{});
      await apply(prior.enabled).catch(()=>{});
      throw error;
    }
  }
  return {
    status: () => status().catch(()=>({supported:false,enabled:false})),
    async setEnabled(enabled) {
      if (platform==='win32') await setWindows(enabled);
      else await setFiles(enabled);
      const result=await status();
      if (result.enabled!==enabled) throw Error('OS scheduler did not apply the change');
      return result;
    },
  };
}
