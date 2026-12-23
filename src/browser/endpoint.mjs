export const PLAYGROUND = 'https://workers.cloudflare.com/playground';

/**
 * An endpoint is a server which listens, a variable named `server`, or a function in `module.exports`.
 *
 * @param {string} source
 * @returns {string}
 */
export const ensureListening = (source) => {
  if (/\.listen\(/.test(source)) {
    return source;
  }

  const server = /^(?:const|let|var)\s+server\b/m.test(source)
    ? 'server'
    : `require('http').createServer(module.exports)`;

  return `${source}\n${server}.listen(8080);`;
};

/**
 * @param {string} source
 * @returns {number|undefined} The port, when it is written in the call to `listen()`
 */
export const findPort = (source) => Number(source.match(/\.listen\([^)]*?\b(\d{2,5})\b/)?.[1]) || undefined;

/**
 * @param {string} source
 * @param {{ port: number, packages?: string }} options `packages` is the bundle made at conversion time
 * @returns {string} The same server, as a Cloudflare Worker
 */
export const toCloudflare = (source, { port, packages }) => [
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
  source.replace(/^\s*(['"])use strict\1;?\s*/, '').trim(),
  '',
  `export default httpServerHandler({ port: ${port} });`,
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
