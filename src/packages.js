'use strict';

const {builtinModules} = require('module');
const {buildSync} = require('esbuild');

// The ones which behave as they do with Node, even when the reader changes the code. See src/browser/worker.mjs
const SUPPORTED = ['events', 'path', 'util'];

const REQUIRE = /\brequire\(\s*(['"])([^'"./][^'"]*)\1\s*\)/g;

// What a web browser does not have, or does not do as Node does
const GLOBALS = /\b(process|global)\.|\b(Buffer|setImmediate)\b|^(import|export)\s/gm;

const isBuiltin = name => name.startsWith('node:') || builtinModules.includes(name);
const isUnsupported = name => isBuiltin(name) && !SUPPORTED.includes(name.replace('node:', ''));

/**
 * @param {string} source
 * @param {RegExp} pattern
 * @returns {string[]} Its last group which matches, without duplicates
 */
function findAll (source, pattern) {
  const names = [];
  source.replace(pattern, (...args) => names.push(args.slice(1, -2).filter(Boolean).pop()));

  return Array.from(new Set(names)).sort();
}

/**
 * @param {string} source
 * @returns {{ packages: string[], unsupported: string[] }} npm packages, and what a web browser cannot do
 */
function listDependencies (source) {
  const names = findAll(source, REQUIRE);

  return {
    packages: names.filter(name => !isBuiltin(name)),
    unsupported: names.filter(isUnsupported).concat(findAll(source, GLOBALS)),
  };
}

/**
 * @param {string[]} packages
 * @returns {string} Both a file name and a CSS class name
 */
const getBundleName = (packages) => packages.map(name => name.replace(/\//g, '__')).join('+');

/**
 * Asciidoctor extensions are synchronous, and so is this function.
 *
 * @param {string[]} packages
 * @param {string} resolveDir Where to look for `node_modules`
 * @returns {{ code: string, unsupported: string[] }} CommonJS code which exports each package by its name, and the Node modules it needs
 */
function bundle (packages, resolveDir) {
  const names = packages.map(name => JSON.stringify(name));

  const {outputFiles, metafile} = buildSync({
    stdin: {
      contents: `module.exports = {${names.map(name => `get ${name} () { return require(${name}); }`)}};`,
      resolveDir,
    },
    bundle: true,
    minify: true,
    write: false,
    metafile: true,
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    external: builtinModules.concat('node:*'),
    define: {
      // Learners are better off with the error messages meant for developers
      'process.env.NODE_ENV': '"development"',
      // Packages which look for Node expect files that their browser version does not have
      'process.versions.node': 'undefined',
      'process.browser': 'true',
      global: 'globalThis',
    },
    logLevel: 'silent',
  });

  const [{imports}] = Object.values(metafile.outputs);

  return {
    code: outputFiles[0].text,
    unsupported: Array.from(new Set(imports.map(({path}) => path.replace('node:', '')).filter(isUnsupported))),
  };
}

module.exports = {bundle, getBundleName, listDependencies};
