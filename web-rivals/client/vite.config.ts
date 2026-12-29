import { defineConfig } from 'vite';

// GameCenter port: the client builds straight into the site's public folder, so
// Sites uploads it as a plain static asset. Fixed file names keep the service
// worker shell list simple. `base` matches the URL the games table uses.
export default defineConfig({
  base: '/play/web-rivals/',
  server: { port: 5173, host: true },
  preview: { port: 4173 },
  build: {
    target: 'es2022',
    sourcemap: false,
    outDir: '../../server/public/play/web-rivals',
    emptyOutDir: true,
    assetsDir: '',
    rollupOptions: {
      output: {
        entryFileNames: 'app.js',
        chunkFileNames: '[name].js',
        assetFileNames: '[name][extname]',
      },
    },
  },
});
