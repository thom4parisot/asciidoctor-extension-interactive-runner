'use strict';

const {builtinModules} = require('module');
const {buildSync} = require('esbuild');
const supported = require('./modules.json');

// Old versions of Node do not know all of the modules we provide
const NODE_MODULES = Array.from(new Set(builtinModules.concat(supported)));

const REQUIRE = /\brequire\(\s*(['"])([^'"./][^'"]*)\1\s*\)|^import\s(?:[^'"]*\sfrom\s*)?(['"])([^'"./][^'"]*)\3/gm;

/**
 * @param {string} source
 * @returns {{ packages: string[], unsupported: string[] }} npm packages, and Node modules without a browser equivalent
 */
function listDependencies (source) {
  const names = [];
  source.replace(REQUIRE, (_, q1, required, q2, imported) => names.push(required || imported));

  const isBuiltin = name => name.startsWith('node:') || NODE_MODULES.includes(name);
  const unique = [...new Set(names)].sort();

  return {
    packages: unique.filter(name => !isBuiltin(name)),
    unsupported: unique.filter(isBuiltin).filter(name => !supported.includes(name.replace('node:', ''))),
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
 * @returns {string} CommonJS code, which exports each package by its name
 */
function bundle (packages, resolveDir) {
  const names = packages.map(name => JSON.stringify(name));

  return buildSync({
    stdin: {
      contents: `module.exports = {${names.map(name => `get ${name} () { return require(${name}); }`)}};`,
      resolveDir,
    },
    bundle: true,
    minify: true,
    write: false,
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    external: NODE_MODULES.concat('node:*'),
    define: {
      // Learners are better off with the error messages meant for developers
      'process.env.NODE_ENV': '"development"',
      // Packages which look for Node expect files that their browser version does not have
      'process.versions.node': 'undefined',
      'process.browser': 'true',
      global: 'globalThis',
    },
    logLevel: 'silent',
  }).outputFiles[0].text;
}

module.exports = {bundle, getBundleName, listDependencies};
