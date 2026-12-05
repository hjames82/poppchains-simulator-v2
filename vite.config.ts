import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Two pages: the operator app (index.html) and the monitor output window (output.html).
export default defineConfig({
  base: './',
  plugins: [react()],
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
