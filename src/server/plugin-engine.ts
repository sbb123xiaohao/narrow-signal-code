import variant from '@jitl/quickjs-singlefile-browser-release-sync';
import { newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline } from 'quickjs-emscripten-core';
import type { PluginArguments } from '../shared/plugins.js';

// No host objects or functions cross this boundary. The guest receives JSON
// values and returns JSON through a fresh QuickJS context for each execution.
let module: ReturnType<typeof newQuickJSWASMModuleFromVariant> | undefined;
export const prepareEngine = () => module ??= newQuickJSWASMModuleFromVariant(variant);
type Engine = Awaited<ReturnType<typeof prepareEngine>>;

function evaluate(engine: Engine, script: string, syntaxOnly = false): string {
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
        if (Buffer.byteLength(text) > 16_384) throw new Error('Tool output exceeds 16 KiB.');
        return text;
      } finally { value.dispose(); }
    } finally { context.dispose(); }
  } finally { runtime.dispose(); }
}

function constructor(code: string, runner = false) {
  return `new Function('args', 'project', ${runner ? "'run', " : ''}${JSON.stringify("'use strict';\n" + code)})`;
}

export function compileTools(engine: Engine, codes: string[]) {
  evaluate(engine, codes.map(code => constructor(code) + ';').join('\n') + '\n"ok"', true);
}

export function runTool(engine: Engine, code: string, args: PluginArguments, files: {path: string; text: string}[],
                        executor?: {code: string; plugin: string; tool: string}) {
  const input = JSON.stringify(JSON.stringify({ args, project: { files }, plugin: executor?.plugin, tool: executor?.tool }));
  return evaluate(engine, `(() => {
    const encode = JSON.stringify;
    const AsyncResult = Promise;
    const data = JSON.parse(${input});
    const run = () => ${constructor(code)}(data.args, data.project);
    const value = ${executor ? constructor(executor.code, true) + '({ plugin: data.plugin, tool: data.tool, input: data.args }, data.project, run)' : 'run()'};
    if (value instanceof AsyncResult) throw new Error('Return a synchronous JSON value.');
    return encode(value);
  })()`);
}
