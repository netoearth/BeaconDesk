import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const rootDir = process.cwd();
const outDir = path.join(rootDir, 'dist-electron');
const skipVite = process.argv.includes('--skip-vite');

async function main() {
  if (!skipVite) {
    console.log('[desktop:build] Building frontend with Vite...');
    execSync('npm run build', { stdio: 'inherit', cwd: rootDir });
  }

  fs.mkdirSync(outDir, { recursive: true });

  console.log('[desktop:build] Bundling Electron main & preload...');
  await build({
    entryPoints: [
      path.join(rootDir, 'electron', 'main.ts'),
      path.join(rootDir, 'electron', 'preload.ts'),
    ],
    outdir: outDir,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    outExtension: { '.js': '.cjs' },
    external: ['electron'],
    sourcemap: false,
    minify: false,
  });

  console.log('[desktop:build] Bundling embedded backend server.mjs...');
  await build({
    entryPoints: [path.join(rootDir, 'server.ts')],
    outfile: path.join(outDir, 'server.mjs'),
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    packages: 'external',
    external: ['vite', 'vite-plugin-pwa', '@tailwindcss/vite', '@vitejs/plugin-react', 'electron'],
    sourcemap: false,
    minify: false,
  });

  console.log('[desktop:build] Desktop bundle ready in dist-electron/');
}

main().catch((err) => {
  console.error('[desktop:build] Failed:', err);
  process.exit(1);
});
