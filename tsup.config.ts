import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  outDir: 'dist',
  target: 'es2020',
  // Bundle tiny workspace/runtime deps so the agent is a drop-in file for existing bots.
  noExternal: ['zod', 'socket.io-client'],
  external: ['bun:sqlite', 'zapo-js'],
});
