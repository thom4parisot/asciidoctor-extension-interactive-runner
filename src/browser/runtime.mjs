import { formatWithOptions, inspect } from 'node-inspect-extracted';
import polyfills from 'runner:modules';
import { trackActivity } from './exit.mjs';

const DIRECTORY = '/home/example';
const FILENAME = `${DIRECTORY}/index.js`;
const MAX_OUTPUTS = 100;
const UNAVAILABLE = /^(child_process|cluster|crypto|dgram|dns|http2|inspector|repl|tls|v8|worker_threads)(\/|$)/;

// Chromium only keeps 10 of them, and hides the example when packages are involved
Error.stackTraceLimit = 100;

let exampleURL = '';
let isServing = () => false;
let sent = 0;

/** @type {{ text?: string, error?: boolean, line?: number|null }[]} Outputs whose text is not known yet, and those which follow */
const queue = [];
const PENDING = Symbol('pending');

const flush = () => {
  while (queue[0]?.text !== undefined) {
    postMessage({ type: 'output', ...queue.shift() });
  }
};

/** @param {{ text?: string, error?: boolean, alert?: boolean, line?: number|null }} output */
const send = (output) => {
  sent++;

  if (sent <= MAX_OUTPUTS) {
    queue.push(output);
    flush();
  }
  else if (sent === MAX_OUTPUTS + 1) {
    // A worker cannot interrupt its own endless loop, but the page can
    postMessage({ type: 'overflow' });
  }
};

/**
 * Line of the example which is being executed, whichever function it is in.
 *
 * @param {string} [stack]
 * @returns {number|null}
 */
const getLine = (stack = new Error().stack ?? '') => {
  const file = [exampleURL, FILENAME].find(name => name && stack.includes(`${name}:`));

  return file ? parseInt(stack.slice(stack.indexOf(`${file}:`) + file.length + 1), 10) || null : null;
};

/**
 * Browsers do not agree on the format of a stack: this is the one of Node, limited to the example.
 *
 * @param {Error} error
 */
const normalizeStack = (error) => {
  const lines = (error.stack ?? '').split('\n');
  // Firefox also tells what scheduled the code, after lines such as `setTimeout handler*name@url:1:2`
  const end = lines.findIndex(line => /^[^@(]*\*.*@/.test(line));
  const frames = lines.slice(0, end === -1 ? undefined : end).filter(line => exampleURL && line.includes(exampleURL)).map(line => {
    // `    at name (url:1:2)` with Chromium, `name@url:1:2` with the others
    const name = line.match(/^\s*at (.+?) \(/)?.[1] ?? line.match(/^(.*?)@/)?.[1] ?? '';
    const position = line.split(exampleURL)[1].replace(/\)$/, '');
    const caller = name.replace(/^(async )?self\.example$/, '$1Object.<anonymous>').replace(/[/<]+$/, '');

    return caller && !caller.startsWith('self.example') ? `    at ${caller} (${FILENAME}${position})` : `    at ${FILENAME}${position}`;
  });

  if (!error.stack?.includes(FILENAME)) {
    const title = error.message ? `${error.name}: ${error.message}` : error.name;
    Object.defineProperty(error, 'stack', { value: [title, ...frames].join('\n'), configurable: true, writable: true });
  }
};

/**
 * @param {unknown[]} args
 * @returns {string} What Node displays
 */
const format = (...args) => {
  args.filter(arg => arg instanceof Error).forEach(normalizeStack);

  return formatWithOptions({}, ...args);
};

/**
 * JavaScript does not tell the state of a promise, contrary to Node. But a settled promise wins a race.
 *
 * @param {Promise<unknown>} promise
 * @returns {Promise<string>}
 */
const formatPromise = (promise) => Promise.race([
  promise.then(value => `Promise { ${format('%O', value)} }`, error => `Promise { <rejected> ${format('%O', error)} }`),
  Promise.resolve().then(() => PENDING)
]).then(text => text === PENDING ? 'Promise { <pending> }' : text);

/**
 * @param {boolean} error
 * @param {unknown[]} args
 */
const log = (error, args) => {
  const output = { error, line: getLine() };

  if (!args.some(arg => arg instanceof Promise)) {
    return send({ ...output, text: format(...args) });
  }

  // The next outputs wait for this one, in order to remain in the same order
  send(output);
  Promise.all(args.map(arg => arg instanceof Promise ? formatPromise(arg) : format(arg))).then(texts => {
    output.text = texts.join(' ');
    flush();
  });
};

/** @param {unknown} error */
const fail = (error) => {
  const isError = error instanceof Error;

  send({
    error: true, alert: true,
    line: isError ? getLine(error.stack) : null,
    text: isError ? `${error.name}: ${error.message}` : `Uncaught ${inspect(error)}`
  });
};

for (const [names, error] of [[['log', 'info', 'debug', 'dir', 'table'], false], [['warn', 'error', 'trace'], true]]) {
  for (const name of names) {
    console[name] = (...args) => log(error, args);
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
    modules.os.type = () => 'Linux';
    modules.os.platform = () => 'linux';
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
    const http = await import('./http.mjs');
    const servers = http.createHttp(port => postMessage({ type: 'listening', port }));

    isServing = http.isServing;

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
  let whenIdle;

  if (ids.size || /\b(process|Buffer|global|setImmediate)\b/.test(everything)) {
    whenIdle = trackActivity();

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
      platform: 'linux',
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

  // A server keeps the process alive
  whenIdle?.(() => isServing() || process.emit('exit', process.exitCode ?? 0));
};
