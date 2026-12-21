import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {sourceKit} from '../dist/server/archive.js';
import {version} from '../dist/shared/version.js';
import {workspaceSchemaVersion} from '../dist/server/workspace-schema.js';
import {readSandboxRunners} from './build-sandbox.mjs';
const manifest=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
if(manifest.version!==version||manifest.nuvoraWorkspaceSchema!==workspaceSchemaVersion||
   !['core-runtime.js','agent-engine.js','edit-evidence.js','workspace-prompt.js','workspace-edits.js','session-runs.js','permissions.js','isolation.js','isolation-linux.js','isolation-macos.js','isolation-windows.js','isolation-wsl.js','work-commands.js','sandbox-result.js','sandbox-files.js','mcp-runtime.js','project-instructions.js','plugin-files.js','agent-controls.js','agent-hooks.js','read-targets.js','verification.js','edit-feedback.js','command-output.js','git-workspace.js','git-worktrees.js','investigations.js','language-worker.mjs'].every(name=>existsSync(new URL('../dist/server/'+name,import.meta.url)))||
   readSandboxRunners(fileURLToPath(new URL('../',import.meta.url))).size!==2)
  throw Error('The release build is incomplete. Build with NUVORA_ZIG or use the matching complete source kit.');
const dir=new URL('../release/',import.meta.url);
mkdirSync(dir,{recursive:true});
const dest=new URL('narrow-signal-code-'+version+'-complete.zip',dir);
const bytes=sourceKit();
writeFileSync(dest,bytes);console.log(fileURLToPath(dest)+' ('+bytes.length+' bytes)');
