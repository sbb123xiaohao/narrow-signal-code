import variant from '@jitl/quickjs-singlefile-browser-release-sync';
import { newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline } from 'quickjs-emscripten-core';
import type { PluginArguments, WorkspaceOperation } from '../shared/plugins.js';

// No host objects or functions cross this boundary. The guest receives JSON
// values and returns JSON through a fresh QuickJS context for each execution.
type Engine = Awaited<ReturnType<typeof newQuickJSWASMModuleFromVariant>>;
let module: Promise<Engine> | undefined;
let ready: Engine | undefined;
export const prepareEngine = () => module ??= newQuickJSWASMModuleFromVariant(variant).then(engine => ready = engine);

function evaluate(engine: Engine, script: string, syntaxOnly = false, outputLimit = 16_384): string {
  const runtime = engine.newRuntime({ memoryLimitBytes: 24 * 1024 * 1024, maxStackSizeBytes: 256 * 1024 });
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + 300));
  try {
    const context = runtime.newContext();
    try {
      const result = context.evalCode(script, 'nuvora-plugin.js', { type: 'global' });
      if (result.error) {
        let detail = '';
        try {
          if (syntaxOnly) {
            const message = context.getProp(result.error, 'message');
            try { detail = context.getString(message); } finally { message.dispose(); }
          }
        } finally { result.error.dispose(); }
        throw new Error(detail.slice(0, 300) || 'JavaScript error');
      }
      const value = result.value;
      try {
        if (context.typeof(value) !== 'string') throw new Error('Return a JSON value.');
        const text = context.getString(value);
        if (Buffer.byteLength(text) > outputLimit) throw new Error('Plugin output exceeds its limit.');
        return text;
      } finally { value.dispose(); }
    } finally { context.dispose(); }
  } finally { runtime.dispose(); }
}

function constructor(code: string, runner = false, inject = false) {
  return `new Function('args', 'project', ${runner ? "'run', " : ''}${inject ? "'services', " : ''}${JSON.stringify("'use strict';\n" + code)})`;
}

export function compileTools(engine: Engine, codes: string[], components: {code:string; runner:boolean; inject:boolean}[] = []) {
  const scripts = [...codes.map(code => constructor(code)), ...components.map(item => constructor(item.code, item.runner, item.inject))];
  evaluate(engine, scripts.join(';\n') + ';\n"ok"', true);
}

export type ServiceScripts = Record<string,string>;
function serviceArgument(services?: ServiceScripts) {
  if (!services) return '';
  const entries = Object.entries(services).map(([name, code]) => `[${JSON.stringify(name)},${constructor(code)}.bind(undefined)]`);
  return `, Object.freeze(Object.assign(Object.create(null), Object.fromEntries([${entries.join(',')}])))`;
}

// Workspace stores prepare the WASM module before opening. A fresh guest can
// then run synchronously inside an existing SQLite transaction.
export function runComponent(code: string, args: unknown, outputLimit: number, services?: ServiceScripts): unknown {
  if (!ready) throw new Error('Plugin engine is not initialized.');
  const input = JSON.stringify(args);
  if (Buffer.byteLength(input) > 6 * 1024 * 1024) throw new Error('Plugin input exceeds its limit.');
  const script = `(() => {
    const encode = JSON.stringify;
    const AsyncResult = Promise;
    const value = ${constructor(code, false, Boolean(services))}(JSON.parse(${JSON.stringify(input)}), undefined${serviceArgument(services)});
    if (value instanceof AsyncResult) throw new Error('Return a synchronous JSON value.');
    return encode(value);
  })()`;
  return JSON.parse(evaluate(ready, script, false, outputLimit));
}

export function runTool(engine: Engine, code: string | undefined, args: PluginArguments, files: {path: string; text: string}[],
                        executor?: {code: string; plugin: string; tool: string; services?: ServiceScripts; target: string; workspace?: WorkspaceOperation}) {
  const metadata = executor && {plugin: executor.plugin, tool: executor.tool,
    target: executor.target, workspace: executor.workspace};
  const input = JSON.stringify(JSON.stringify({ args, project: { files }, metadata }));
  return evaluate(engine, `(() => {
    const encode = JSON.stringify;
    const AsyncResult = Promise;
    const data = JSON.parse(${input});
    const run = ${code === undefined ? 'undefined' : '() => ' + constructor(code) + '(data.args, data.project)'};
    const value = ${executor ? constructor(executor.code, true, Boolean(executor.services)) +
      '({ ...data.metadata, input: data.args }, data.project, run' + serviceArgument(executor.services) + ')' : 'run()'};
    if (value instanceof AsyncResult) throw new Error('Return a synchronous JSON value.');
    return encode(value);
  })()`);
}
