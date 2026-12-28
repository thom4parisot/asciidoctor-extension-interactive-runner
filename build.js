'use strict';

// Node 10 executes it too, when the extension is installed from its Git repository

const {readdirSync, readFileSync, statSync, writeFileSync} = require('fs');
const {join} = require('path');
const {buildSync} = require('esbuild');

const outdir = join(__dirname, 'dist');
const directory = join(__dirname, 'src', 'browser');
const BUNDLED = ['@jspm/core', 'node-inspect-extracted', 'path-unified'];

const options = { outdir, bundle: true, minify: true, target: 'es2022', legalComments: 'none', logLevel: 'warning' };

buildSync({ ...options, entryPoints: [join(directory, 'client.mjs')], format: 'esm' });
// It is a classic worker, as `importScripts()` does not exist in the others
buildSync({
  ...options,
  entryPoints: [join(directory, 'worker.mjs')],
  format: 'iife',
  define: { global: 'globalThis' },
  inject: [join(directory, 'process.mjs')],
});

writeFileSync(join(outdir, 'LICENSES.txt'), BUNDLED.map(name => {
  const directory = join(__dirname, 'node_modules', name);
  const file = readdirSync(directory).find(file => /^licen[sc]e/i.test(file));
  const {author, license} = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));

  return `${name}\n\n${file ? readFileSync(join(directory, file), 'utf8') : `${license}, ${author.name || author}`}`;
}).join('\n\n---\n\n'));

for (const file of ['client.js', 'worker.js']) {
  console.log(`dist/${file}`, `${statSync(join(outdir, file)).size} bytes`);
}
