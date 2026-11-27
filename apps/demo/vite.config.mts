import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cpSync } from 'node:fs';

const demoRoot = dirname(fileURLToPath(import.meta.url));
const coreRoot = resolve(demoRoot, '../../packages/cafe-core');
const workspaceRoot = resolve(demoRoot, '../..');

function browserAliases(): Plugin {
  const replacements = new Map([
    [resolve(coreRoot, 'src/db/index.ts'), resolve(coreRoot, 'src/demo-runtime/worker-database.ts')],
    [resolve(coreRoot, 'src/db/index'), resolve(coreRoot, 'src/demo-runtime/worker-database.ts')],
    [resolve(coreRoot, 'src/db'), resolve(coreRoot, 'src/demo-runtime/worker-database.ts')],
    [resolve(coreRoot, 'src/config/cafe.ts'), resolve(demoRoot, 'config.ts')],
    [resolve(coreRoot, 'src/config/cafe'), resolve(demoRoot, 'config.ts')],
  ]);
  return {
    name: 'cafe-browser-runtime',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source === 'node:crypto') return resolve(coreRoot, 'src/demo-runtime/crypto.ts');
      if (source === 'next/image') return resolve(demoRoot, 'image.tsx');
      let candidate: string;
      if (source.startsWith('@tampiloka/cafe-core/')) {
        candidate = resolve(coreRoot, source.slice('@tampiloka/cafe-core/'.length));
      } else if (source.startsWith('@/')) {
        candidate = resolve(coreRoot, source.slice(2));
      } else if (source.startsWith('.') && importer) {
        candidate = resolve(dirname(importer.split('?')[0]), source);
      } else if (isAbsolute(source)) {
        candidate = resolve(source.split('?')[0]);
      } else {
        candidate = source;
      }
      return replacements.get(candidate) || null;
    },
  };
}

export default defineConfig({
  root: demoRoot,
  publicDir: resolve(coreRoot, 'public'),
  plugins: [
    browserAliases(),
    react(),
    {
      name: 'pages-output',
      closeBundle() {
        cpSync(resolve(demoRoot, 'public'), resolve(demoRoot, 'dist'), { recursive: true });
      },
    },
  ],
  resolve: {
    alias: {
      '@tampiloka/cafe-core': coreRoot,
    },
  },
  define: {
    'process.env.CAFE_DEMO_DB': '"1"',
    'process.env.CAFE_DEMO_EMPTY': '"0"',
  },
  optimizeDeps: {
    exclude: ['@electric-sql/pglite', '@electric-sql/pglite/worker'],
  },
  worker: {
    format: 'es',
    plugins: () => [browserAliases()],
  },
  build: {
    outDir: resolve(demoRoot, 'dist'),
    emptyOutDir: true,
    assetsInlineLimit: 0,
    target: 'es2022',
  },
  server: {
    host: '127.0.0.1',
    port: 4173,
    fs: {
      allow: [workspaceRoot],
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
  },
});
