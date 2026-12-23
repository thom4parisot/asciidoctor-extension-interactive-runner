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
 * @param {number} port
 * @returns {string} The same server, as a Cloudflare Worker
 */
export const toCloudflare = (source, port) => [
  `import { createRequire } from 'node:module';`,
  `import { httpServerHandler } from 'cloudflare:node';`,
  '',
  `const require = createRequire('/');`,
  /\bmodule\.exports\b/.test(source) && 'const module = { exports: {} };',
  '',
  source.replace(/^\s*(['"])use strict\1;?\s*/, '').trim(),
  '',
  `export default httpServerHandler({ port: ${port} });`,
  ''
].filter(line => line !== false).join('\n');
