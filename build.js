'use strict';

const {readdirSync, readFileSync, rmSync, statSync, writeFileSync} = require('fs');
const {join} = require('path');
const esbuild = require('esbuild');
const modules = require('./src/modules.json');

const outdir = join(__dirname, 'dist');

// Modules the runtime provides by itself, see src/browser/runtime.mjs
const BUILT_IN = ['fs/promises', 'net', 'process'];

// @jspm/core does not know about `path.win32`
const ALTERNATIVES = { path: 'path-unified' };

const BUNDLED = ['@jspm/core', 'fetch-to-node', 'node-inspect-extracted', 'path-unified'];

let replacedProcesses = 0;

/** @type {import('esbuild').Plugin} */
const polyfills = {
  name: 'polyfills',
  setup (build) {
    // Node modules are loaded on demand: most of the examples do not need any of them
    build.onResolve({ filter: /^runner:modules$/ }, () => ({ path: 'modules', namespace: 'runner' }));
    build.onLoad({ filter: /.*/, namespace: 'runner' }, () => ({
      contents: `export default {${
        modules
          .filter(name => !BUILT_IN.includes(name))
          .map(name => `${JSON.stringify(name)}: () => import('${ALTERNATIVES[name] ?? `@jspm/core/nodelibs/${name}`}')`)
          .join(',\n')
      }}`,
      resolveDir: __dirname,
    }));

    build.onResolve({ filter: /^node:/ }, ({ path, kind, resolveDir }) => {
      return build.resolve(path.replace('node:', '@jspm/core/nodelibs/'), { kind, resolveDir });
    });

    // Every polyfill embeds its own copy of `process`, whose working directory is always `/`.
    // They have to share ours, otherwise relative paths are wrong.
    build.onLoad({ filter: /[\\/]@jspm[\\/]core[\\/]nodelibs[\\/]browser[\\/]chunk-.+\.js$/ }, ({ path }) => {
      if (!/\bprocess as p\b/.test(readFileSync(path, 'utf8'))) {
        return null;
      }

      replacedProcesses++;

      return {
        contents: `import process from ${JSON.stringify(join(__dirname, 'src', 'browser', 'process.mjs'))};
          export { process as p, process as e };`,
        resolveDir: __dirname,
      };
    });
  }
};

async function build () {
  rmSync(outdir, { recursive: true, force: true });

  await esbuild.build({
    entryPoints: ['client', 'worker', 'sw'].map(name => join(__dirname, 'src', 'browser', `${name}.mjs`)),
    outdir,
    bundle: true,
    splitting: true,
    minify: true,
    format: 'esm',
    target: 'es2022',
    chunkNames: 'chunks/[name]-[hash]',
    define: { global: 'globalThis' },
    legalComments: 'none',
    plugins: [polyfills],
    logLevel: 'warning',
  });

  if (replacedProcesses === 0) {
    throw new Error('@jspm/core has changed: its private copies of `process` are not replaced anymore.');
  }

  writeFileSync(join(outdir, 'LICENSES.txt'), BUNDLED.map(name => {
    const directory = join(__dirname, 'node_modules', name);
    const file = readdirSync(directory).find(file => /^licen[sc]e/i.test(file));
    const {author, license} = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));

    return `${name}\n\n${file ? readFileSync(join(directory, file), 'utf8') : `${license}, ${author?.name ?? author}`}`;
  }).join('\n\n---\n\n'));

  for (const file of ['client.js', 'worker.js', 'sw.js']) {
    console.log(`dist/${file}`, `${statSync(join(outdir, file)).size} bytes`);
  }
}

build().catch(error => {
  console.error(error.message);
  process.exit(1);
});
