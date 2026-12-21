import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import { build as buildEsbuild } from 'esbuild';
import { build as buildVite } from 'vite';
import { readSandboxRunners, writeSandboxRunners } from './build-sandbox.mjs';
import { buildDistribution } from './build-output.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const sandboxRunners = process.env.NUVORA_ZIG ? new Map() : readSandboxRunners(root);
await buildDistribution(root, async out => {
  cpSync(path.join(root, 'static'), path.join(out, 'public'), {
    recursive: true,
    filter: source => !['icon.ico','icon.icns'].includes(path.basename(source)),
  });
  for (const folder of ['server', 'shared', 'desktop', 'sync']) {
    const target = path.join(out, folder);
    mkdirSync(target, { recursive: true });
    for (const entry of readdirSync(path.join(root, 'src', folder))) {
      if (!entry.endsWith('.ts')) continue;
      const bundled = (folder==='server'&&['language-worker.ts','plugin-engine.ts','plugin-node-worker.ts','mcp-runtime.ts','document-worker.ts','releases.ts','word-layout.ts','sandbox-result.ts','openai-identity.ts'].includes(entry)) || (folder==='sync'&&['mail.ts','wechat.ts'].includes(entry));
      if (bundled) continue;
      const source = readFileSync(path.join(root, 'src', folder, entry), 'utf8');
      const script = stripTypeScriptTypes(source, { mode: 'strip' });
      writeFileSync(path.join(target, entry.replace(/\.ts$/, '.js')), script);
    }
  }
  for (const preload of ['window-preload.cjs', 'desktop-pet-preload.cjs']) {
    cpSync(path.join(root, 'src/desktop', preload), path.join(out, 'desktop', preload));
  }
  // Bundle the same avatar implementation for the isolated desktop window.
  await buildEsbuild({
    entryPoints: [path.join(root, 'static/desktop-pet/pet.js')],
    outfile: path.join(out, 'public/desktop-pet/pet.js'),
    platform: 'browser', target: 'chrome134', format: 'iife', bundle: true, minify: true,
  });
  await buildEsbuild({
    entryPoints: ['site','ocr-worker'].map(name=>path.join(root,'src','web',name+'.ts')),
    outdir: path.join(out,'public','app'), platform:'browser', target:'chrome134', format:'esm', bundle:true, minify:true,
  });
  await buildEsbuild({
    entryPoints: [path.join(root, 'src/server/plugin-engine.ts')],
    outfile: path.join(out, 'server/plugin-engine.js'),
    platform: 'node',
    target: 'node24',
    format: 'esm',
    bundle: true,
    minify: true,
  });
  await buildEsbuild({
    entryPoints: [path.join(root, 'src/server/plugin-node-worker.ts')],
    outfile: path.join(out, 'server/plugin-node-worker.mjs'),
    platform: 'node',
    target: 'node24',
    format: 'esm',
    bundle: true,
    minify: true,
  });
  for (const name of ['document','language']) await buildEsbuild({
    entryPoints: [path.join(root,'src/server/'+name+'-worker.ts')],
    outfile:path.join(out,'server/'+name+'-worker.mjs'),
    target:'node24',
    platform:'node',
    format:'esm',
    bundle:true,
    minify:true,
    banner:{js:"import { createRequire } from 'node:module'; const require = createRequire(import.meta.url), __filename = import.meta.filename, __dirname = import.meta.dirname;"},
  });
  for (const name of ['releases','word-layout','sandbox-result','mcp-runtime','openai-identity']) await buildEsbuild({
    entryPoints:[path.join(root,'src/server',name+'.ts')],outfile:path.join(out,'server',name+'.js'),
    target:'node24',platform:'node',format:'esm',bundle:true,minify:true,
    banner:{js:"import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"},
    external:['../shared/contracts.js', ...(name === 'sandbox-result' ? ['./files.js', './sandbox-files.js'] : [])],
  });
  await buildEsbuild({
    entryPoints:[path.join(root,'src/sync/mail.ts')],
    outfile:path.join(out,'sync/mail.js'),
    target:'node24',platform:'node',format:'esm',bundle:true,minify:true,
    banner:{js:"import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"},
  });
  await buildEsbuild({
    entryPoints:[path.join(root,'src/sync/wechat.ts')],outfile:path.join(out,'sync/wechat.js'),
    target:'node24',platform:'node',format:'esm',bundle:true,minify:true,
    external:['../shared/contracts.js','./auth.js'],
  });
  const pdfAssets=path.join(out,'public/pdf-assets');
  const pdfPackage=path.join(root,'node_modules/pdfjs-dist');
  mkdirSync(path.join(pdfAssets,'wasm'),{recursive:true});
  for(const name of ['cmaps','standard_fonts']){
    cpSync(path.join(pdfPackage,name),path.join(pdfAssets,name),{recursive:true});
  }
  cpSync(path.join(pdfPackage,'iccs'),path.join(pdfAssets,'iccs'),{recursive:true});
  for(const file of ['pdf.min.mjs','pdf.worker.min.mjs']){
    cpSync(path.join(pdfPackage,'build',file),path.join(pdfAssets,file));
  }
  for(const file of readdirSync(path.join(pdfPackage,'wasm'))){
    if(!file.startsWith('quickjs-')&&!file.endsWith('QUICKJS')){
      cpSync(path.join(pdfPackage,'wasm',file),path.join(pdfAssets,'wasm',file));
    }
  }
  const ocrAssets=path.join(out,'public/ocr');
  mkdirSync(ocrAssets,{recursive:true});
  for(const name of ['tesseract.esm.min.js','worker.min.js']){
    cpSync(path.join(root,'node_modules/tesseract.js/dist',name),path.join(ocrAssets,name));
  }
  for(const name of ['lstm','simd-lstm','relaxedsimd-lstm']){
    const file='tesseract-core-'+name+'.wasm.js';
    cpSync(path.join(root,'node_modules/tesseract.js-core',file),path.join(ocrAssets,file));
  }
  for(const lang of ['eng','chi_sim','chi_tra']){
    const file=lang+'.traineddata.gz';
    cpSync(path.join(root,'node_modules/@tesseract.js-data',lang,'4.0.0_best_int',file),path.join(ocrAssets,file));
  }
  const notices = path.join(out, 'licenses');
  mkdirSync(notices, { recursive: true });
  for (const name of ['quickjs-emscripten-core', '@jitl/quickjs-ffi-types', '@jitl/quickjs-singlefile-browser-release-sync',
                      'pdfjs-dist','unpdf','yauzl','buffer-crc32','pend','xmlchars','nodemailer','tesseract.js-core']) {
    cpSync(path.join(root, 'node_modules', name, 'LICENSE'), path.join(notices, name.split('/').at(-1) + '.txt'));
  }
  cpSync(path.join(root,'docs/licenses/saxes.txt'),path.join(notices,'saxes.txt'));
  cpSync(path.join(root,'node_modules/typescript/ThirdPartyNoticeText.txt'),path.join(notices,'typescript-notices.txt'));
  cpSync(path.join(root,'docs/licenses/models-dev.txt'),path.join(notices,'models-dev.txt'));
  cpSync(path.join(root,'docs/licenses/ocr.md'),path.join(notices,'ocr.md'));
  for (const name of ['typescript','@modelcontextprotocol/client','@modelcontextprotocol/core','ajv','cross-spawn','jose','pkce-challenge','eventsource','eventsource-parser','zod','fast-uri','fast-deep-equal','json-schema-traverse','require-from-string','path-key','which','shebang-command','shebang-regex','isexe']) {
    const folder=path.join(root,'node_modules',name);
    const file=readdirSync(folder).find(name=>/^licen[sc]e(?:\..*)?$/i.test(name));
    if(file)cpSync(path.join(folder,file),path.join(notices,name.replaceAll('/','-')+'.txt'));
  }
  for (const [name, filename] of [['tar','LICENSE.md'], ['minipass','LICENSE.md'], ['minizlib','LICENSE']]) {
    cpSync(path.join(root,'node_modules',name,filename),path.join(notices,name+'.txt'));
  }
  cpSync(path.join(root,'node_modules/tesseract.js/LICENSE.md'),path.join(notices,'tesseract.js.txt'));
  for(const name of ['tesseract.min.js.LICENSE.txt','worker.min.js.LICENSE.txt']){
    cpSync(path.join(root,'node_modules/tesseract.js/dist',name),path.join(notices,'ocr-'+name));
  }
  await buildVite({ configFile: path.join(root, 'vite.config.ts'), build: { outDir: path.join(out, 'public') } });
  cpSync(path.join(out, 'public/workbench.html'), path.join(out, 'public/index.html'));
  writeSandboxRunners(root, sandboxRunners, out);
});
console.log('Built local service, desktop entry, sync service, browser UI and source download.');
