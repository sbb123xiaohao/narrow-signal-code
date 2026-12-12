import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// Keep the model API, account discovery and OAuth on the same network path.
// A desktop session follows the system proxy, including PAC configurations.
// Local model runtimes and the standalone server use the native Node transport.
export const modelFetch: typeof fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (process.versions.electron && process.type === 'browser' && url.protocol === 'https:' &&
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    const { net } = require('electron') as typeof import('electron');
    return net.fetch(input instanceof URL ? input.href : input, { ...init, credentials: 'omit', cache: 'no-store' });
  }
  return globalThis.fetch(input, init);
};
