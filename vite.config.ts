import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Test recordings: the app (opened with ?record=<seconds>) posts what it saw and
 * drew (chain fit per frame + small JPEG frames) to /__rec, saved outside the repo
 * in ~/popp-chains-data/rec/ (they show people, so they never go into git).
 */
function recordings(): Plugin {
  const handler = (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, next: () => void) => {
    if (req.method !== 'POST' || !req.url?.startsWith('/__rec')) return next();
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const dir = join(process.env.DATA_DIR ?? join(homedir(), 'popp-chains-data'), 'rec');
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `rec-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
      writeFileSync(file, Buffer.concat(chunks));
      res.end(file);
    });
  };
  return {
    name: 'popp-recordings',
    configureServer: (s) => void s.middlewares.use(handler),
    configurePreviewServer: (s) => void s.middlewares.use(handler),
  };
}

// Two pages: the operator app (index.html) and the monitor output window (output.html).
export default defineConfig({
  base: './',
  plugins: [react(), recordings()],
  build: {
    rollupOptions: {
      input: {
        main: new URL('index.html', import.meta.url).pathname,
        output: new URL('output.html', import.meta.url).pathname
      }
    }
  },
  server: { host: true }
});
