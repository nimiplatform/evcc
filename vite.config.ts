import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(({ mode }) => {
  const isWebTarget =
    mode === 'web' || mode === 'web-release' || process.env.NIMI_APP_CARRIER === 'web';
  return {
    root: rootDir,
    base: './',
    cacheDir: path.resolve(rootDir, '.vite'),
    optimizeDeps: {
      entries: [path.resolve(rootDir, 'index.html')],
    },
    resolve: {
      alias: {
        '@': path.resolve(rootDir, 'src'),
      },
    },
    plugins: [
      nimiAppVitePlugin({ root: rootDir }),
      react(),
      tailwindcss(),
    ],
    build: {
      outDir: path.resolve(rootDir, isWebTarget ? 'dist-web' : 'dist/renderer'),
      emptyOutDir: true,
    },
    server: {
      watch: {
        ignored: [
          '**/.nimi/local/**',
          '**/dist/**',
          '**/dist-electron/**',
          '**/dist-electron-package/**',
          '**/dist-web/**',
          '**/dist-mobile/**',
        ],
      },
    },
  };
});
