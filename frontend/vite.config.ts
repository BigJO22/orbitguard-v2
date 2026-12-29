import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// GitHub Pages is served from /orbitguard-v2/ (built with `--mode pages`).
// Vercel and normal production builds use the root path.
export default defineConfig(({ mode }) => ({
  base: mode === 'pages' ? '/orbitguard-v2/' : '/',
  plugins: [react()],
}));
