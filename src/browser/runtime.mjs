import { formatWithOptions, inspect } from 'node-inspect-extracted';
import polyfills from 'runner:modules';

const DIRECTORY = '/home/example';
const FILENAME = `${DIRECTORY}/index.js`;
const RUNTIME_URLS = [location.href, new URL('.', import.meta.url).href];
const MAX_OUTPUTS = 1000;
const UNAVAILABLE = /^(child_process|cluster|crypto|dgram|dns|http2|inspector|repl|tls|v8|worker_threads)(\/|$)/;

// Chromium only keeps 10 of them, and hides the example when packages are involved
Error.stackTraceLimit = 100;

let exampleURL = '';
let sent = 0;

/** @param {{ text: string, error?: boolean, line?: number|null }} output */
const send = (output) => {
  if (sent < MAX_OUTPUTS) {
    postMessage({ type: 'output', ...output });
  }
  else if (sent === MAX_OUTPUTS) {
    // A worker cannot interrupt its own endless loop, but the page can
    postMessage({ type: 'overflow' });
  }

  sent++;
};

/**
 * Line of the example which is being executed, whichever function it is in.
 *
 * @param {string} [stack]
 * @returns {number|null}
 */
const getLine = (stack = new Error().stack ?? '') => {
  const index = exampleURL ? stack.indexOf(exampleURL) : -1;

  return index === -1 ? null : parseInt(stack.slice(index + exampleURL.length + 1), 10) || null;
};

/**
 * @param {unknown[]} args
 * @returns {string} What Node displays, without the stack frames of this runtime
 */
const format = (...args) => {
  const text = formatWithOptions({}, ...args);

  return exampleURL && text.includes(exampleURL)
    ? text.split('\n').filter(line => !RUNTIME_URLS.some(url => line.includes(url))).join('\n').replaceAll(exampleURL, FILENAME)
    : text;
};

/** @param {unknown} error */
const fail = (error) => {
  const isError = error instanceof Error;

  send({
    error: true,
    line: isError ? getLine(error.stack) : null,
    text: isError ? `${error.name}: ${error.message}` : `Uncaught ${inspect(error)}`
  });
};

for (const [names, error] of [[['log', 'info', 'debug', 'dir', 'table'], false], [['warn', 'error', 'trace'], true]]) {
  for (const name of names) {
    console[name] = (...args) => send({ error, line: getLine(), text: format(...args) });
  }
}

addEventListener('error', event => {
  event.preventDefault();
  fail(event.error ?? event.message);
});

addEventListener('unhandledrejection', event => {
  event.preventDefault();
  fail(event.reason);
});

/**
 * Turns `import` statements into `require()` calls, on the same lines.
 *
 * @param {string} source
 * @returns {string}
 */
const importToRequire = (source) => source
  .replace(/^import\s+(['"][^'"]+['"]);?/gm, 'require($1);')
  .replace(/^import\s+([\w$]+)?\s*,?\s*(\{[^}]*\}|\*\s+as\s+[\w$]+)?\s*from\s*(['"][^'"]+['"]);?/gm, (_, name, others, id) => {
    const targets = [
      name && `${name} = require.default(${id})`,
      others && `${others.replace(/^\*\s+as\s+/, '').replace(/\s+as\s+/g, ': ')} = require(${id})`,
    ];

    return `const ${targets.filter(Boolean).join(', ')};`;
  });

/**
 * Safari tells the line numbers of a script which has a URL, but not those of `new Function()`.
 *
 * @param {string} code
 * @returns {Function}
 */
const compile = (code) => {
  const wrapper = `self.example = async function (require, module, exports, __filename, __dirname) {${code}\n}`;

  exampleURL = URL.createObjectURL(new Blob([wrapper], { type: 'text/javascript' }));

  try {
    importScripts(exampleURL);
  }
  catch (error) {
    // Chromium tells that `importScripts()` failed, which is none of the business of the reader
    throw new SyntaxError(error.message.replace(/^Failed to execute .+?: /, ''));
  }

  const { example } = self;
  delete self.example;

  return example;
};

/** @param {string} source */
const listRequired = (source) => new Set(
  [...source.matchAll(/\brequire(?:\.default)?\(\s*['"](?:node:)?([^'"]+)['"]\s*\)/g)].map(([, id]) => id)
);

const formatURL = (polyfill, url, { auth, fragment, search } = {}) => {
  if (!(url instanceof URL)) {
    return polyfill.format(url);
  }

  return Object.assign(
    new URL(url),
    auth === false && { username: '', password: '' },
    fragment === false && { hash: '' },
    search === false && { search: '' }
  ).href;
};

/**
 * Loads the Node modules the code asks for. The others are never downloaded.
 *
 * @param {Set<string>} ids
 * @param {{ source: string, process: object|undefined }} context
 */
const loadModules = async (ids, { source, process }) => {
  const modules = { process };
  const load = async (id) => {
    const loaded = await polyfills[id]();
    return loaded.default ?? loaded;
  };

  await Promise.all([...ids].filter(id => polyfills[id]).map(async id => {
    modules[id] = await load(id);
  }));

  if (ids.has('util')) {
    modules.util = { ...modules.util, inspect, format: (...args) => formatWithOptions({}, ...args) };
  }

  if (ids.has('url')) {
    // The polyfill ignores the options
    modules.url = { ...modules.url, format: (url, options) => formatURL(modules.url, url, options) };
  }

  if (ids.has('os')) {
    modules.os.userInfo = () => ({ username: 'example', uid: 1000, gid: 1000, shell: null, homedir: '/home' });
    modules.os.cpus = () => Array.from({ length: navigator.hardwareConcurrency ?? 1 }, () => ({ model: 'browser', speed: 0 }));
  }

  if (ids.has('fs') || ids.has('fs/promises')) {
    const fs = modules.fs ??= await load('fs');

    fs.mkdirSync(DIRECTORY, { recursive: true });
    fs.writeFileSync(FILENAME, source);
    fs.writeFileSync(`${DIRECTORY}/package.json`, '{\n  "name": "example",\n  "version": "1.0.0"\n}\n');
    modules['fs/promises'] = fs.promises;
  }

  if (ids.has('http') || ids.has('https') || ids.has('net')) {
    const { createHttp } = await import('./http.mjs');
    const servers = createHttp(port => postMessage({ type: 'listening', port }));

    modules.http = { ...modules.http, ...servers };
    modules.net = servers;
  }

  return modules;
};

/**
 * @param {object} example
 * @param {string} example.source
 * @param {string} example.version What `process.version` displays
 * @param {string} [example.packages] CommonJS bundle which exports the npm packages by name
 */
export const run = async ({ source, version, packages = '' }) => {
  const code = importToRequire(source);
  const everything = `${code}\n${packages}`;
  const ids = listRequired(everything);
  const node = version.replace(/^v/, '').replace(/^\d+$/, '$&.0.0');
  let process;

  if (ids.size || /\b(process|Buffer|global|setImmediate)\b/.test(everything)) {
    globalThis.setImmediate ??= (callback, ...args) => setTimeout(callback, 0, ...args);
    globalThis.clearImmediate ??= clearTimeout;

    const [{ default: shared, createOutput }, { Buffer }] = await Promise.all([
      import('./process.mjs'),
      import('@jspm/core/nodelibs/buffer')
    ]);

    process = Object.assign(shared, {
      argv: ['/usr/bin/node', FILENAME],
      cwd: () => DIRECTORY,
      env: { HOME: '/home' },
      exit (code = process.exitCode ?? 0) {
        process.emit('exit', code);
        close();
      },
      stdout: createOutput(text => send({ line: getLine(), text: text.replace(/\n$/, '') })),
      stderr: createOutput(text => send({ error: true, line: getLine(), text: text.replace(/\n$/, '') })),
      version: `v${node}`,
      versions: { ...shared.versions, node },
    });

    Object.assign(globalThis, { Buffer, global: globalThis, process });
  }

  const modules = await loadModules(ids, { source, process });

  const require = (id) => {
    const name = id.replace(/^node:/, '');

    if (Object.hasOwn(modules, name) && modules[name]) {
      return modules[name];
    }

    throw Object.assign(
      new Error(UNAVAILABLE.test(name) ? `'${id}' cannot run in a web browser` : `Cannot find module '${id}'`),
      { code: 'MODULE_NOT_FOUND' }
    );
  };

  require.default = (id) => {
    const loaded = require(id);
    return loaded?.__esModule && 'default' in loaded ? loaded.default : loaded;
  };

  const module = { exports: {}, id: '.', filename: FILENAME };

  if (process) {
    process.mainModule = require.main = module;
  }

  try {
    if (packages) {
      const bundle = { exports: {} };
      new Function('module', 'exports', 'require', packages)(bundle, bundle.exports, require);
      Object.defineProperties(modules, Object.getOwnPropertyDescriptors(bundle.exports));
    }

    await compile(code).call(module.exports, require, module, module.exports, FILENAME, DIRECTORY);
  }
  catch (error) {
    fail(error);
  }
};
