import { ensureListening, PLAYGROUND, toCloudflare } from './endpoint.mjs';

const LABELS = {
  en: {
    run: '▶ run code',
    code: 'Editable code',
    console: 'Console',
    outputs: count => count === 0 ? 'No output' : `${count} output${count > 1 ? 's' : ''}`,
    overflow: 'Stopped: too many outputs.',
    preview: 'Server response',
    noPreview: 'The preview requires HTTPS, or localhost.',
    copy: 'Copy for Cloudflare',
    copied: 'Copied: paste it in the playground.',
    notCopied: 'The browser refused to copy the code.',
    open: 'Open Cloudflare Playground',
  },
  fr: {
    run: '▶ voir le résultat',
    code: 'Code modifiable',
    console: 'Console',
    outputs: count => count === 0 ? 'Aucune sortie' : `${count} sortie${count > 1 ? 's' : ''}`,
    overflow: 'Arrêté : trop de sorties.',
    preview: 'Réponse du serveur',
    noPreview: 'L’aperçu nécessite HTTPS, ou localhost.',
    copy: 'Copier pour Cloudflare',
    copied: 'Copié : collez-le dans le playground.',
    notCopied: 'Le navigateur a refusé de copier le code.',
    open: 'Ouvrir le playground Cloudflare',
  },
};

/** @type {Map<string, (request: object, reply: MessagePort) => void>} */
const servers = new Map();

/** @returns {Promise<void>} Resolves when the service worker is able to serve previews */
let startPreviews = () => {
  const ready = (async () => {
    navigator.serviceWorker.addEventListener('message', ({ data, ports: [reply] }) => servers.get(data.id)?.(data, reply));
    navigator.serviceWorker.startMessages();

    const { installing, waiting, active } = await navigator.serviceWorker.register(
      new URL('sw.js', import.meta.url),
      { scope: new URL('preview/', import.meta.url).pathname }
    );
    const serviceWorker = installing ?? waiting ?? active;

    if (serviceWorker.state !== 'activated') {
      await new Promise(resolve => serviceWorker.addEventListener('statechange', () => {
        return serviceWorker.state === 'activated' && resolve();
      }));
    }
  })();

  startPreviews = () => ready;
  return ready;
};

const createElement = (name, properties, ...children) => {
  const element = Object.assign(document.createElement(name), properties);
  element.append(...children);
  return element;
};

/**
 * @param {HTMLElement} code
 * @returns {string} The source code, without the callouts nor the values we display
 */
const getSource = (code) => {
  const copy = code.cloneNode(true);
  copy.querySelectorAll('.interactive-value, .conum + b, .conum').forEach(element => element.remove());

  return copy.textContent.replace(/[ \t]*\/\/[ \t]*(?:\(\d+\)[ \t]*)*$/gm, '');
};

/**
 * @param {HTMLElement} code
 * @param {number} line
 * @param {HTMLElement} value At the end of the line, or below it when it is a block
 */
const insertValue = (code, line, value) => {
  const offset = value.matches('.interactive-value--block') ? 1 : 0;
  const texts = document.createTreeWalker(code, NodeFilter.SHOW_TEXT, text => {
    return text.parentElement.closest('.interactive-value') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
  });

  let current = 1;

  while (texts.nextNode()) {
    const { currentNode: text } = texts;

    for (let index = text.data.indexOf('\n'); index !== -1; index = text.data.indexOf('\n', index + 1)) {
      if (current++ === line) {
        return text.splitText(index + offset).before(value);
      }
    }
  }

  code.append(value);
};

/** @param {HTMLElement} element */
const makeInteractive = (element) => {
  const code = element.querySelector('code');
  const getOption = (name) => element.className.match(new RegExp(`(?:^|\\s)interactive--${name}(\\S+)`))?.[1];
  const labels = LABELS[element.closest('[lang]')?.lang.split('-')[0]] ?? LABELS.en;
  const packages = getOption('packages--');
  const isEndpoint = element.classList.contains('interactive--endpoint');
  const id = isEndpoint && globalThis.crypto.randomUUID?.();

  const button = createElement('button', { type: 'button', className: 'interactive-run' }, code.dataset.label ?? labels.run);
  const status = createElement('span', { className: 'interactive-status', role: 'status' });
  const toolbar = createElement('div', { className: 'interactive-toolbar' }, button, status);

  /** @type {Worker|undefined} */
  let worker;
  /** @type {{ text: string, error: boolean, line: number|null }[]} */
  let outputs = [];
  /** @type {Map<number, HTMLElement>} */
  let values = new Map();
  /** @type {HTMLElement[]} */
  let results = [];

  const reset = () => {
    worker?.terminate();
    [...values.values(), ...results].forEach(node => node.remove());
    code.normalize();
    [worker, outputs, values, results] = [undefined, [], new Map(), []];
    status.textContent = '';
  };

  const show = (...nodes) => {
    results.push(...nodes);
    element.append(...nodes);
  };

  /** Values are at the end of their line. The console tells the order when lines cannot. */
  const display = (output) => {
    const { text, error, line } = output;
    const isOrdered = line !== null && line >= (outputs.at(-1)?.line ?? 0);
    let log = results.find(node => node.matches('.interactive-console'));

    outputs.push(output);

    if (line !== null) {
      const value = values.get(line) ?? createElement('samp', { className: 'interactive-value', contentEditable: 'false' });

      value.append(values.has(line) ? `\n${text}` : text);
      value.classList.toggle('interactive-value--block', value.textContent.includes('\n'));
      value.classList.toggle('interactive--error', error);
      values.set(line, value);
      insertValue(code, line, value);
    }

    const createLine = ({ text, error }) => createElement('samp', { className: error ? 'interactive--error' : '' }, `${text}\n`);

    if (log) {
      log.append(createLine(output));
    }
    else if (!isOrdered) {
      log = createElement('pre', { className: 'interactive-console', ariaLabel: labels.console }, ...outputs.map(createLine));
      results.push(log);
      toolbar.after(log);
    }

    status.textContent = labels.outputs(outputs.length);
  };

  /** @param {number} port */
  const preview = async (port) => {
    const frame = createElement('iframe', { className: 'interactive-preview', title: labels.preview });

    if (packages === undefined) {
      const copied = createElement('span', { role: 'status' });
      const copy = createElement('button', {
        type: 'button',
        onclick: () => navigator.clipboard.writeText(toCloudflare(ensureListening(getSource(code)), port)).then(
          () => copied.textContent = labels.copied,
          () => copied.textContent = labels.notCopied
        )
      }, labels.copy);
      const link = createElement('a', { href: PLAYGROUND, target: '_blank', rel: 'noopener' }, labels.open);

      show(createElement('div', { className: 'interactive-toolbar' }, copy, link, copied));
    }

    if (!id || !navigator.serviceWorker) {
      return status.textContent = labels.noPreview;
    }

    const current = worker;
    await startPreviews();

    // The code may have been executed again in the meantime
    if (current === worker) {
      servers.set(id, (request, reply) => current.postMessage({ ...request, type: 'request', port }, [reply]));
      frame.src = new URL(`preview/${id}/`, import.meta.url);
      results.push(frame);
      toolbar.after(frame);
    }
  };

  const run = () => {
    reset();

    const source = getSource(code);

    worker = new Worker(new URL('worker.js', import.meta.url), { type: 'module' });
    worker.onerror = ({ message }) => display({ text: message ?? 'Worker error', error: true, line: null });
    worker.onmessage = ({ data }) => {
      if (data.type === 'output') {
        display({ error: false, ...data });
      }
      else if (data.type === 'overflow') {
        worker.terminate();
        display({ text: labels.overflow, error: true, line: null });
      }
      else if (data.type === 'listening' && isEndpoint) {
        preview(data.port);
      }
      else if (data.type === 'done' && results.length === 0) {
        status.textContent = labels.outputs(outputs.length);
      }
    };
    worker.postMessage({
      type: 'run',
      source: isEndpoint ? ensureListening(source) : source,
      version: getOption('runtime--node-'),
      packages: packages && new URL(`packages/${encodeURIComponent(packages)}.js`, import.meta.url).href,
    });
  };

  button.addEventListener('click', run);
  element.append(toolbar);

  try {
    code.contentEditable = 'plaintext-only';
    code.spellcheck = false;
    code.role = 'textbox';
    code.ariaMultiLine = 'true';
    code.ariaLabel = labels.code;
    // Values are out of date as soon as the code changes
    code.addEventListener('beforeinput', () => outputs.length && reset());
  }
  catch {
    // This browser is not able to edit plain text: the code still runs
  }
};

document.querySelectorAll('.interactive--javascript').forEach(makeInteractive);
document.body.dataset.interactiveRuntime = 'loaded';
