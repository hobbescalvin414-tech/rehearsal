import { mkdirSync } from 'node:fs'
import { build } from 'esbuild'
for (const name of ['core','pi','dsh']) {
  await build({
    entryPoints: ['packages/' + name + '/index.ts'],
    outfile: 'packages/' + name + '/dist/index.js',
    bundle: true, platform: 'node', format: 'esm', packages: 'external',
    target: 'node22'
  })
}
mkdirSync('dist', { recursive: true })
