import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    'index': 'src/index.ts',
    'bin/cli': 'bin/cli.ts',
  },
  format: ['cjs'],
  dts: true,
  clean: false,
  sourcemap: true,
  shims: true,
  external: ['pg'],
});
