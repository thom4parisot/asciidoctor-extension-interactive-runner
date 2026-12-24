export const PLAYGROUND = 'https://workers.cloudflare.com/playground';

// Without a call to `listen()`, an endpoint is a variable named `server`, or a function in `module.exports`
const LISTEN = /\.listen\(/;
const DEFAULT_PORT = 8080;

/**
 * @param {string} source
 * @returns {number|undefined} The port, when it is written in the call to `listen()`
 */
export const findPort = (source) => LISTEN.test(source)
  ? Number(source.match(/\.listen\([^)]*?\b(\d{2,5})\b/)?.[1]) || undefined
  : DEFAULT_PORT;

/** @param {string} source */
const ensureListening = (source) => {
  const server = /^(?:const|let|var)\s+server\b/m.test(source) ? 'server' : `require('http').createServer(module.exports)`;

  return LISTEN.test(source) ? source : `${source}\n${server}.listen(${DEFAULT_PORT});`;
};

/**
 * @param {string} source
 * @param {string} [packages] The bundle made at conversion time
 * @returns {string} The same server, as a Cloudflare Worker
 */
export const toCloudflare = (source, packages) => [
  `import { createRequire } from 'node:module';`,
  `import { httpServerHandler } from 'cloudflare:node';`,
  '',
  ...(packages ? [
    `const nodeRequire = createRequire('/');`,
    'const packages = loadPackages(nodeRequire, { exports: {} });',
    'const require = (name) => name in packages ? packages[name] : nodeRequire(name);',
  ] : [
    `const require = createRequire('/');`,
  ]),
  ...(/\bmodule\.exports\b/.test(source) ? ['const module = { exports: {} };'] : []),
  '',
  ensureListening(source.replace(/^\s*(['"])use strict\1;?\s*/, '').trim()),
  '',
  `export default httpServerHandler({ port: ${findPort(source)} });`,
  '',
  ...(packages ? [
    '// The npm packages of this example',
    'function loadPackages (require, module) {',
    packages.trim(),
    'return module.exports;',
    '}',
    '',
  ] : []),
].join('\n');
