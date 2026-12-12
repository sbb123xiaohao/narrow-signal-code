import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';

const root = path.dirname(fileURLToPath(import.meta.url));
const renderer = path.join(root, 'src/renderer');

export default defineConfig({
  root: renderer,
  base: './',
  publicDir: false,
  plugins: [solid()],
  server: {
    host: '127.0.0.1',
    proxy: {
      '/api': process.env.NUVORA_DEV_API || 'http://127.0.0.1:4178',
    },
  },
  build: {
    outDir: path.join(root, 'dist/public'),
    emptyOutDir: false,
    target: 'chrome134',
    rollupOptions: {
      input: path.join(renderer, 'workbench.html'),
    },
  },
});