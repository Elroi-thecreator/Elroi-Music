import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: '/music/',
  plugins: [react()],
  preview: {
    allowedHosts: true,
  },
});
