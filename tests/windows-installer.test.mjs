import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { recoverReset, resetFolders, validateInstallPath } from '../windows/data-reset.mjs';
import { samplePdf } from './document-samples.mjs';

const locations = {
  profile: 'C:\\Users\\Demo', localAppData: 'C:\\Users\\Demo\\AppData\\Local',
  appData: 'C:\\Users\\Demo\\AppData\\Roaming', systemRoot: 'C:\\Windows',
  programFiles: 'C:\\Program Files', programFilesX86: 'C:\\Program Files (x86)', programData: 'C:\\ProgramData',
};

const packagedWindows = process.platform === 'win32' && Boolean(process.versions.electron) && path.basename(process.execPath) === 'Nuvora Code.exe';

test('Electron setup recognizes the physical archive in the packaged application', {skip:!packagedWindows}, () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../windows/data-reset.mjs', import.meta.url)),
    'program', path.dirname(process.execPath)], {
    env: {...process.env, ELECTRON_RUN_AS_NODE:'1'}, windowsHide:true, encoding:'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
});

test('packaged Windows Electron extracts text from a PDF using its bundled worker', {skip:!packagedWindows}, async () => {
  const module = path.join(path.dirname(process.execPath), 'resources', 'app.asar', 'dist', 'server', 'documents.js');
  const {extractDocument} = await import(pathToFileURL(module).href);
  const pdf = await extractDocument('pdf', samplePdf(['Windowed PDF extraction']), AbortSignal.timeout(10_000));
  assert.match(pdf.text, /Windowed PDF extraction/);
});

test('packaged Windows Electron resolves a TypeScript definition using the unpacked worker', {skip:!packagedWindows}, async t=>{
  const module=path.join(path.dirname(process.execPath),'resources','app.asar','dist','server','workspace-tools.js');
  const {runWorkspaceTool}=await import(pathToFileURL(module).href);
  const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'narrow-language-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.writeFileSync(path.join(root,'one.ts'),'export function openFile() {}');
  fs.writeFileSync(path.join(root,'two.ts'),"import {openFile} from './one';\nopenFile();");
  const page=await runWorkspaceTool(root,'navigate-code',{path:'two.ts',line:2,column:1,action:'definition'},()=>{});
  assert.equal(page.navigation.method,'typescript');
  assert.equal(page.results[0].path,'one.ts');
});

test('custom install locations support another drive, spaces, Unicode and the default folder', () => {
  for (const folder of ['D:\\应用\\Nuvora Code', 'E:\\Tools\\nuvora', 'C:\\Users\\Demo\\AppData\\Local\\Programs\\Nuvora Code'])
    assert.equal(validateInstallPath(folder, locations), folder);
  assert.equal(validateInstallPath('D:/Apps/Narrow Signal/', locations), 'D:\\Apps\\Narrow Signal');
});

test('install paths cannot cover Windows, a user profile, setup files or application data', () => {
  for (const folder of ['C:\\', 'D:\\', 'C:\\Users', locations.profile, locations.localAppData,
    locations.appData, locations.programFiles, locations.programFilesX86, locations.programData,
    'C:\\Windows\\App', 'C:\\Users\\Demo\\.nuvora-code', 'C:\\Users\\Demo\\.nuvora-code\\App',
    'C:\\Users\\Demo\\AppData\\Roaming\\Nuvora Code', 'C:\\Users\\Demo\\AppData\\Local\\Nuvora Code Setup\\App',
    'C:\\Apps\\..\\Windows\\App']) assert.throws(() => validateInstallPath(folder, locations), /folder|root/);
});

test('relative paths, network shares and invalid Windows path characters are rejected', () => {
  for (const folder of ['', 'Apps\\Narrow Signal', '\\\\server\\share\\Narrow Signal', 'C:Apps\\Narrow Signal', 'D:\\Apps\\bad:name', 'D:\\Apps\\bad*name',
    'C:\\Users\\Demo\\.nuvora-code.', 'C:\\Users\\Demo\\.nuvora-code \\App'])
    assert.throws(() => validateInstallPath(folder, locations), /absolute folder/);
});

function fixture(t) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nuvora-reset-'));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const workspace = path.join(profile, '.nuvora-code');
  const roaming = path.join(profile, 'Roaming');
  const roots = [workspace, path.join(roaming, 'Narrow Signal'), path.join(roaming, 'nuvora-code')];
  const unrelated = path.join(profile, 'project');
  for (const folder of [...roots, unrelated]) {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'sample'), path.basename(folder));
  }
  const journal = path.join(profile, 'data-reset.json');
  return { profile, roots, unrelated, journal };
}

function interrupt(roots, journal, phase, indices) {
  const id = 'a6b59cc3-1fe2-4e26-8f83-7d9394543fe1';
  for (const index of indices) fs.renameSync(roots[index], roots[index] + '.nuvora-setup-' + id);
  fs.writeFileSync(journal, JSON.stringify({ id, phase, indices: roots.map((_, index) => index) }));
  return roots.map(root => root + '.nuvora-setup-' + id);
}

test('clean reinstall clears the default data folders while retaining a separate project', t => {
  const { roots, unrelated, journal } = fixture(t);
  fs.symlinkSync(unrelated, path.join(roots[0], 'linked-project'), 'junction');
  assert.deepEqual(resetFolders(roots, journal), []);
  for (const folder of roots) assert.equal(fs.existsSync(folder), false);
  assert.equal(fs.readFileSync(path.join(unrelated, 'sample'), 'utf8'), 'project');
  assert.equal(fs.existsSync(journal), false);
});

function registerProjects(root, projects) {
  const db = new DatabaseSync(path.join(root,'workspace.sqlite'));
  try {
    db.exec('CREATE TABLE projects(root TEXT NOT NULL)');
    const insert = db.prepare('INSERT INTO projects(root) VALUES(?)');
    for (const project of projects) insert.run(project);
  } finally { db.close(); }
}

test('clean reinstall retains nested registered projects through repeated cleanup', t => {
  const { roots, unrelated, journal } = fixture(t);
  const projects = [path.join(roots[0],'code','中文项目'), path.join(roots[1],'working-copy')];
  for (const project of projects) {
    fs.mkdirSync(project,{recursive:true});
    fs.writeFileSync(path.join(project,'work.txt'),'project data');
  }
  const sibling = path.join(roots[0],'code','unrelated.txt');
  fs.writeFileSync(sibling,'remove');
  registerProjects(roots[0],[...projects, unrelated]);
  assert.deepEqual(resetFolders(roots, journal), []);
  assert.equal(fs.existsSync(sibling),false);
  assert.equal(fs.existsSync(path.join(roots[0],'workspace.sqlite')),false);
  assert.equal(fs.existsSync(path.join(roots[1],'sample')),false);
  fs.writeFileSync(path.join(roots[0],'new-settings'),'reset again');
  assert.deepEqual(resetFolders(roots, journal), []);
  assert.equal(fs.existsSync(path.join(roots[0],'new-settings')),false);
  for (const project of projects) assert.equal(fs.readFileSync(path.join(project,'work.txt'),'utf8'),'project data');
});

test('a project covering an application data root blocks cleanup before changing files', t => {
  const { roots, journal } = fixture(t);
  registerProjects(roots[0],[roots[0]]);
  assert.throws(() => resetFolders(roots,journal),/project covers/);
  for (const root of roots) assert.equal(fs.existsSync(path.join(root,'sample')),true);
  assert.equal(fs.existsSync(journal),false);
});

test('keep-data uninstall removes caches and update packages while retaining keys and project files', t => {
  const { roots, journal } = fixture(t);
  const root = roots[1], cache = path.join(root,'Cache'), updates = path.join(root,'updates');
  const project = path.join(cache,'src');
  for (const dir of [project,path.join(root,'model-keys'),path.join(updates,'versions')]) fs.mkdirSync(dir,{recursive:true});
  for (const file of [path.join(cache,'temporary'),path.join(project,'code'),path.join(root,'model-keys','daily.bin'),
    path.join(updates,'releases.json'),path.join(updates,'settings.json'),path.join(updates,'versions','update.zip')])
    fs.writeFileSync(file,'sample');
  registerProjects(roots[0],[project]);
  assert.deepEqual(resetFolders(roots,journal,{keepData:true}),[]);
  for (const file of [path.join(cache,'temporary'),path.join(updates,'releases.json'),path.join(updates,'versions')])
    assert.equal(fs.existsSync(file),false);
  for (const file of [path.join(roots[0],'workspace.sqlite'),path.join(project,'code'),path.join(root,'model-keys','daily.bin'),path.join(updates,'settings.json')])
    assert.equal(fs.existsSync(file),true);
});

test('an interrupted reset rolls back when it moves individual files around a protected project', t => {
  const { roots, journal } = fixture(t);
  const project = path.join(roots[0],'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project,'source.txt'),'keep');
  registerProjects(roots[0],[project]);
  let moves = 0;
  assert.throws(() => resetFolders(roots,journal,{rename(original,moved) {
    if (++moves === 2) throw new Error('simulated sharing violation');
    fs.renameSync(original,moved);
  }}), /sharing violation/);
  assert.equal(fs.readFileSync(path.join(project,'source.txt'),'utf8'),'keep');
  for (const root of roots) assert.equal(fs.existsSync(path.join(root,'sample')),true);
  assert.equal(fs.existsSync(journal),false);
});

test('if one data move fails, clean reinstall restores all original data', t => {
  const { profile, roots, journal } = fixture(t);
  assert.throws(() => resetFolders(roots, journal, {
    rename(original, moved) {
      if (original === roots[1]) throw new Error('simulated sharing violation');
      fs.renameSync(original, moved);
    },
  }), /simulated sharing violation/);
  for (const folder of roots) {
    assert.equal(fs.readFileSync(path.join(folder, 'sample'), 'utf8'), path.basename(folder));
  }
  assert.equal(fs.existsSync(journal), false);
  assert.equal(fs.readdirSync(profile).some(entry => entry.includes('.nuvora-setup-')), false);
});

test('recovery reverses interrupted moves before the reset is committed', t => {
  const { roots, journal } = fixture(t);
  const moved = interrupt(roots, journal, 'prepared', [0, 1]);
  assert.deepEqual(recoverReset(roots, journal), []);
  for (const folder of roots) {
    assert.equal(fs.readFileSync(path.join(folder, 'sample'), 'utf8'), path.basename(folder));
  }
  for (const folder of moved) assert.equal(fs.existsSync(folder), false);
  assert.equal(fs.existsSync(journal), false);
});

test('recovery finishes a committed reset and preserves newly created data', t => {
  const { roots, journal } = fixture(t);
  const moved = interrupt(roots, journal, 'committed', [0, 1, 2]);
  fs.mkdirSync(roots[0]);
  fs.writeFileSync(path.join(roots[0], 'new'), 'new data');
  assert.deepEqual(recoverReset(roots, journal), []);
  assert.equal(fs.readFileSync(path.join(roots[0], 'new'), 'utf8'), 'new data');
  for (const folder of moved) assert.equal(fs.existsSync(folder), false);
  assert.equal(fs.existsSync(journal), false);
});

test('recovery retains a legacy cleanup folder containing an already moved registered project', t => {
  const { roots, journal } = fixture(t);
  const project = path.join(roots[0],'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project,'source.txt'),'recoverable project');
  registerProjects(roots[0],[project]);
  const [moved] = interrupt(roots,journal,'committed',[0,1,2]);
  assert.deepEqual(recoverReset(roots,journal),[moved]);
  assert.equal(fs.readFileSync(path.join(moved,'project','source.txt'),'utf8'),'recoverable project');
  assert.equal(fs.existsSync(journal),true);
});

test('a linked data root is rejected before any data moves', t => {
  const { roots, unrelated, journal } = fixture(t);
  fs.rmSync(roots[1], { recursive: true });
  fs.symlinkSync(unrelated, roots[1], 'junction');
  assert.throws(() => resetFolders(roots, journal), /Unexpected folder or junction/);
  assert.equal(fs.existsSync(path.join(roots[0], 'sample')), true);
  assert.equal(fs.existsSync(path.join(unrelated, 'sample')), true);
  assert.equal(fs.existsSync(journal), false);
});
