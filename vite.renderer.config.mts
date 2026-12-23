import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react-swc';
import { deriveDevServerPort } from './devServerPort.mts';
import { identityDefines } from './buildIdentity.mts';

export default defineConfig(() => ({
  plugins: [react()],
  define: identityDefines,
  server: {
    // Not strictPort: on a rare hash collision Vite auto-increments, and the
    // Forge plugin injects the actual bound port into
    // MAIN_WINDOW_VITE_DEV_SERVER_URL either way.
    port: deriveDevServerPort(process.cwd()),
  },
  build: {
    minify: false,
  },
  optimizeDeps: {
    exclude: ['xterm'],
  },
}));
