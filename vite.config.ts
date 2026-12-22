import { defineConfig } from 'vite';

// Relative base so the same build works at the domain root (3d.physioai.online)
// and under any sub-path preview.
export default defineConfig({
  base: './',
  build: { rollupOptions: { input: ['index.html', 'shoulder.html'] } },
});
