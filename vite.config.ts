import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const target = `http://127.0.0.1:${process.env.SAB_API_PORT ?? '4020'}`;

export default defineConfig({
  plugins: [react()],
  // Only imported when a card opens. Found that late, the dev server would reload the page and close the card.
  optimizeDeps: {
    include: ['@codemirror/state', '@codemirror/view', 'y-codemirror.next', 'y-protocols/awareness', 'yjs'],
  },
  server: { proxy: { '/api': { target, ws: true }, '/mcp': target, '/auth': target } },
});
