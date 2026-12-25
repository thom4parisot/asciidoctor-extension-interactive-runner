import { formatWithOptions, inspect } from 'node-inspect-extracted';
import events from '@jspm/core/nodelibs/events';
import util from '@jspm/core/nodelibs/util';
import path from 'path-unified';
import { DIRECTORY } from './process.mjs';

const FILENAME = `${DIRECTORY}/index.js`;
const MAX_OUTPUTS = 100;

const format = (...args) => formatWithOptions({}, ...args);

// They only compute things, hence they behave as they do with Node. See SUPPORTED in src/packages.js
const modules = {
  events,
  path,
  util: { ...util, format, formatWithOptions, inspect },
};

// Chromium only keeps 10 of them, and hides the example when packages are involved
Error.stackTraceLimit = 100;

let exampleURL = FILENAME;
let sent = 0;
let hasFailed = false;

/** @type {{ text?: string, error?: boolean }[]} Outputs whose text is not known yet, and those which follow */
const queue = [];
const PENDING = Symbol('pending');

const flush = () => {
  while (queue[0]?.text !== undefined) {
    const { text, ...output } = queue.shift();
    // This URL contains the whole code, and `error.stack` displays it
    postMessage({ type: 'output', ...output, text: text.replaceAll(exampleURL, FILENAME) });
  }
};

/** @param {{ text?: string, error?: boolean, alert?: boolean }} output */
const send = (output) => {
  if (hasFailed) {
    return;
  }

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
 * Browsers do not agree on the format of a stack: this is the one of Node, limited to the example.
 *
 * @param {Error} error
 */
const normalizeStack = (error) => {
  const lines = (error.stack ?? '').split('\n');
  // Firefox also tells what scheduled the code, after lines such as `setTimeout handler*name@url:1:2`
  const end = lines.findIndex(line => /^[^@(]*\*.*@/.test(line));
  const frames = lines.slice(0, end === -1 ? undefined : end).filter(line => line.includes(exampleURL)).map(line => {
    // `    at name (url:1:2)` with Chromium, `name@url:1:2` with the others
    const name = line.match(/^\s*at (.+?) \(/)?.[1] ?? line.match(/^(.*?)@/)?.[1] ?? '';
    const position = line.split(exampleURL)[1].replace(/\)$/, '');
    const caller = name.replace(/^(self|Object)\.example$/, 'Object.<anonymous>').replace(/[/<]+$/, '');

    return caller && !caller.startsWith('self.example') ? `    at ${caller} (${FILENAME}${position})` : `    at ${FILENAME}${position}`;
  });

  if (!error.stack?.includes(FILENAME)) {
    const title = error.message ? `${error.name}: ${error.message}` : error.name;
    Object.defineProperty(error, 'stack', { value: [title, ...frames].join('\n'), configurable: true, writable: true });
  }
};

/**
 * JavaScript does not tell the state of a promise, contrary to Node. But a settled promise wins a race.
 *
 * @param {Promise<unknown>} promise
 * @returns {Promise<string>}
 */
const formatPromise = (promise) => Promise.race([
  promise.then(value => `Promise { ${inspect(value, { depth: 1 })} }`, error => `Promise { <rejected> ${inspect(error, { depth: 1 })} }`),
  Promise.resolve().then(() => PENDING)
]).then(text => text === PENDING ? 'Promise { <pending> }' : text);

/**
 * @param {boolean} error
 * @param {unknown[]} args
 */
const log = (error, args) => {
  args.filter(arg => arg instanceof Error).forEach(normalizeStack);

  if (!args.some(arg => arg instanceof Promise)) {
    return send({ error, text: format(...args) });
  }

  // The next outputs wait for this one, in order to remain in the same order
  const output = { error };
  send(output);
  Promise.all(args.map(arg => arg instanceof Promise ? formatPromise(arg) : format(arg))).then(texts => {
    output.text = texts.join(' ');
    flush();
  });
};

/**
 * Like Node, an error which is not caught stops everything. The page does it.
 *
 * @param {unknown} error
 */
const fail = (error) => {
  send({
    error: true,
    alert: true,
    text: error instanceof Error ? `${error.name}: ${error.message}` : `Uncaught ${inspect(error)}`
  });
  hasFailed = true;
};

for (const [names, error] of [[['log', 'info', 'debug'], false], [['warn', 'error'], true]]) {
  for (const name of names) {
    console[name] = (...args) => log(error, args);
  }
}

// Rather than displaying something else than Node does
for (const name of ['dir', 'group', 'table', 'trace']) {
  console[name] = () => {
    throw new Error(`console.${name}() cannot run in a web browser`);
  };
}

addEventListener('error', event => {
  event.preventDefault();
  fail(event.error ?? event.message);
});

addEventListener('unhandledrejection', event => {
  event.preventDefault();
  fail(event.reason);
});

/** @param {string} id */
const require = (id) => {
  const name = id.replace(/^node:/, '');

  if (Object.hasOwn(modules, name)) {
    return modules[name];
  }

  throw Object.assign(new Error(`'${id}' cannot run in a web browser`), { code: 'MODULE_NOT_FOUND' });
};

/** @param {string} code CommonJS bundle which exports the npm packages by name */
const loadPackages = (code) => {
  const bundle = { exports: {} };

  new Function('module', 'exports', 'require', code)(bundle, bundle.exports, require);
  Object.defineProperties(modules, Object.getOwnPropertyDescriptors(bundle.exports));
};

/**
 * Safari tells the line numbers of a script which has a URL, but not those of `new Function()`.
 *
 * @param {string} source
 * @returns {Function}
 */
const compile = (source) => {
  const wrapper = `self.example = function (require, module, exports, __filename, __dirname) {${source}\n}`;

  // Safari does not load a `blob:` URL from an isolated worker
  exampleURL = `data:text/javascript,${encodeURIComponent(wrapper)}`;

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

// The value of a code is the one of its last expression. Like the prompt of Node, try an object before a block
const EVALUATE = `
  const source = arguments[5];

  if (/^\\s*{/.test(source) && !/;\\s*$/.test(source)) {
    try {
      return eval('(' + source + '\\n)');
    }
    catch {}
  }

  return eval(source);
`;

addEventListener('message', ({ data: { source, packages } }) => {
  try {
    if (packages) {
      loadPackages(packages);
    }

    const module = { exports: {}, id: '.', filename: FILENAME };
    require.main = module;

    // An example which does not use the console displays its value, as the prompt of Node does
    const hasValue = !/\bconsole\b/.test(source);
    const value = compile(hasValue ? EVALUATE : source).call(module.exports, require, module, module.exports, FILENAME, DIRECTORY, source);

    // To look at a promise would hide that its rejection is not caught
    if (hasValue && value !== 'use strict' && !(value instanceof Promise)) {
      send({ text: inspect(value) });
    }
  }
  catch (error) {
    fail(error);
  }
});

postMessage({ type: 'ready' });
