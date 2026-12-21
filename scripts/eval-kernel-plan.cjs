// Run from Windows Electron. The desktop plan handles sign-in and renewal.
// Only the disposable project and the public test identifier go to WSL.
const {app,safeStorage}=require('electron');
const {spawnSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {parseArgs}=require('node:util');

app.setPath('userData',path.join(app.getPath('appData'),'Nuvora Code'));
app.on('window-all-closed',()=>{});

function grader({distro,node}) {
  const exe=path.join(process.env.SystemRoot||'C:\\Windows','System32','wsl.exe');
  function invoke(...args) {
    const result=spawnSync(exe,[...(distro?['-d',distro]:[]),'--exec',...args],
      {windowsHide:true,timeout:30000,maxBuffer:131072,encoding:'utf8'});
    if(result.error || result.status!==0) throw Error('WSL grading failed. Check the distribution, Bubblewrap and Linux Node.js.');
    return result.stdout.trim();
  }
  const linuxPath=file=>invoke('/usr/bin/wslpath','-au',file);
  const modulePath=linuxPath(path.resolve(__dirname,'../tests/work-projects.mjs'));
  const run=(code,...args)=>invoke(node,'--no-warnings','--input-type=module','-e',code,...args);
  const isolation=linuxPath(path.resolve(__dirname,'../dist/server/isolation-linux.js'));
  run(`import {pathToFileURL} from 'node:url';
    const {probeLinux}=await import(pathToFileURL(process.argv[1]));
    if(probeLinux()!==null)process.exit(1);`,isolation);
  const verify=`import {pathToFileURL} from 'node:url';
    const [modulePath,root,id]=process.argv.slice(1);
    const {grade,sealedProjects,novelProjects,wideProjects,linkedProjects,partialProjects}=await import(pathToFileURL(modulePath));
    const task=[...sealedProjects,...novelProjects,...wideProjects,...linkedProjects,...partialProjects].find(t=>t.id===id);
    console.log(JSON.stringify(await grade(root,task)));`;
  return (root,id)=>JSON.parse(run(verify,modulePath,linuxPath(root),id));
}

async function main() {
  const {values:o}=parseArgs({args:process.argv.slice(2),options:{
    model:{type:'string'},suite:{type:'string'},only:{type:'string'},attach:{type:'boolean'},both:{type:'boolean'},
    distro:{type:'string'},node:{type:'string',default:'/usr/bin/node'},'dry-run':{type:'boolean'},
  }});
  const {sealedProjects,novelProjects,wideProjects,linkedProjects,partialProjects,seed,projectOutcome}=await import('../tests/work-projects.mjs');
  const suites={blind:sealedProjects,novel:novelProjects,wide:wideProjects,linked:linkedProjects,partial:partialProjects};
  if(process.platform!=='win32'||!Object.hasOwn(suites,o.suite)||!o.model||!o.node.startsWith('/')||(o.attach&&o.both))
    throw Error('Use Windows Electron with --model SLUG --suite blind|novel|wide|linked|partial [--only ID] [--attach|--both] [--node /path/to/linux/node] [--distro NAME] [--dry-run]');
  const tasks=suites[o.suite].filter(t=>!o.only||o.only===t.id);
  if(!tasks.length) throw Error('Unknown task.');
  const grade=grader(o);
  const {openWorkspace}=await import('../dist/server/workspace-runtime.js');
  const {openInteractiveCores}=await import('../dist/server/core-runtime.js');
  const {normalizeProvider}=await import('../dist/server/store.js');
  const {desktopPlanProtection}=await import('../dist/desktop/model-vault.js');
  const {workspaceHome}=await import('../dist/server/schedule-tick.js');
  const {ChatGptPlan}=await import('../dist/server/chatgpt-plan.js');
  const {openAiApi}=await import('../dist/shared/chatgpt-plan.js');
  const {withProvider}=await import('../dist/server/providers.js');
  const {projectSandbox}=await import('../dist/server/isolation.js');
  const plan=o['dry-run']?undefined:new ChatGptPlan(workspaceHome(),desktopPlanProtection(safeStorage));
  try {
    let provider;
    if(plan){
      const accounts=plan.view(true).accounts.filter(a=>a.signedIn&&a.sharing&&!a.quotaPaused);
      if(accounts.length!==1)throw Error('Exactly one enabled, signed-in ChatGPT account is required.');
      const models=await plan.models(accounts[0].id,AbortSignal.timeout(20000));
      const model=models.find(item=>item.slug===o.model);
      if(!model)throw Error('The selected model is not listed for this account.');
      provider=normalizeProvider({id:'plan',name:'ChatGPT',kind:'chatgpt',planAccount:accounts[0].id,
        env:'',base:openAiApi,model:model.slug,context:model.context??32768,supportedEfforts:model.supportedEfforts});
    }
    async function attempt(task,attach){
      const folder=await fs.mkdtemp(path.join(os.tmpdir(),'narrow-plan-'));
      try {
        const root=path.join(folder,'project');
        await fs.mkdir(root);
        await seed(root,task);
        if(!plan){
          const initial=grade(root,task.id);
          if(initial.accepted||initial.missing.length||initial.unexpected.length)throw Error('Invalid initial fixture.');
          console.log(JSON.stringify({task:task.id,dryRun:true}));
          return;
        }
        const ws=await openWorkspace(path.join(folder,'data'));
        let cores;
        try {
          cores=openInteractiveCores(ws,root,undefined,plan).cores;
          const {store,plugins,project,runs,turn,keys}=cores.work;
          const settings={...store.settings(),providers:[provider],active:provider.id,approval:'full',trim:true,
            sandboxMode:'wsl',wslDistro:o.distro};
          store.put('settings',settings);
          const session=store.sessions(project.id)[0];
          // Partial selection supplies an entry point and a reference. Both
          // conditions allow further reads through the same host policy.
          const files=attach?(task.preselect??task.target.filter(name=>Object.hasOwn(task.files,name))):[];
          const raw={mode:'build',text:task.text,locale:/[\u4e00-\u9fff]/.test(task.text)?'zh-CN':'en',
            id:randomUUID(),attachments:[],skillIds:[],pluginIds:[],workChecks:false,webSearch:false,
            files,editFromReads:!files.length||Boolean(task.preselect),restrictedCommands:Boolean(task.test)};
          const sandbox=raw.restrictedCommands?await projectSandbox(store,project,true):undefined;
          if(sandbox&&!sandbox.supported)throw Error('WSL command sandbox unavailable.');
          let end;
          const send=(event,data)=>{if(event==='done')end={event,data};};
          const {controller,release}=runs.start(session.id);
          try {
            await withProvider(provider,keys,plan,AbortSignal.any([controller.signal,AbortSignal.timeout(240000)]),
              (key,signal)=>turn({store,plugins,project,session,raw,settings,provider,sandbox,send,key,signal}));
          }catch(error){
            if(!['provider_format','provider_empty','provider_truncated','context_large'].includes(error.code))throw error;
            end={event:'error',data:{code:error.code}};
          }finally{release();}
          const view=store.view(project.id,session.id);
          const result=grade(root,task.id);
          const messages=view.messages.filter(m=>m.role==='assistant');
          console.log(JSON.stringify({task:task.id,attached:files,model:provider.model,
            recordedModels:[...new Set(messages.map(m=>m.model))],requests:messages.length,
            targetCount:task.target.length,steps:view.control?.run?.steps,
            trace:view.pluginCalls.map(c=>[c.tool,c.status,c.error]),
            input:messages.reduce((n,m)=>n+(m.input??0),0),output:messages.reduce((n,m)=>n+(m.output??0),0),
            edits:messages.map(m=>view.edits.filter(e=>e.message===m.id&&e.status==='applied').map(e=>e.path)),
            status:end.data.reason??end.data.code,...projectOutcome(task,view,end,result),...result}));
        }finally{
          await Promise.allSettled(Object.values(cores??{}).flatMap(c=>[c.runs.close(),c.plugins.mcp.close(),c.sync.close()]));
          ws.close();
        }
      }finally{await fs.rm(folder,{recursive:true,maxRetries:4,force:true});}
    }
    for(const task of tasks){
      const modes=plan && o.both?(tasks.indexOf(task)%2===0?[false,true]:[true,false]):[o.attach];
      const pair=await Promise.allSettled(modes.map(attach=>attempt(task,attach)));
      const failed=pair.find(row=>row.status==='rejected');
      if(failed)throw failed.reason;
    }
  }finally{plan?.close();}
}

app.whenReady().then(main).then(()=>app.exit(0),error=>{
  // Never include stack traces, authorization material or provider bodies.
  console.error(error.code||error.message||'evaluation_failed');
  app.exit(1);
});
