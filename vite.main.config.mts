import { defineConfig } from 'vite';
import { identityDefines } from './buildIdentity.mts';

// https://vitejs.dev/config
export default defineConfig({
  // The main process is bundled to CommonJS, where `import.meta.url` is empty; ES
  // module dependencies (the Claude Agent SDK) resolve their own files from it.
  define: {
    ...identityDefines,
    'import.meta.url': 'require("node:url").pathToFileURL(__filename).href',
  },
  build: {
    rolldownOptions: {
      external: ['koffi', 'better-sqlite3', 'postject'],
    },
  },
});
