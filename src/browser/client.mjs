import { ensureListening, findPort, PLAYGROUND, toCloudflare } from './endpoint.mjs';

const LABELS = {
  en: {
    run: 'Run',
    code: 'Editable code',
    console: 'Console',
    overflow: 'Stopped: too many outputs.',
    preview: 'Server response',
    noPreview: 'The preview requires HTTPS, or localhost.',
    elsewhere: 'Try elsewhere',
    cloudflare: 'Try with Cloudflare',
    copyCode: 'Copy the code',
    copyCommand: 'Copy the command',
    codeCopied: 'Code copied.',
    commandCopied: 'Command copied.',
    workerCopied: 'Code copied, paste it in ',
    notCopied: 'The browser refused to copy.',
  },
  fr: {
    run: 'Exécuter',
    code: 'Code modifiable',
    console: 'Console',
    overflow: 'Arrêté : trop de sorties.',
    preview: 'Réponse du serveur',
    noPreview: 'L’aperçu nécessite HTTPS, ou localhost.',
    elsewhere: 'Essayer ailleurs',
    cloudflare: 'Essayer dans Cloudflare',
    copyCode: 'Copier le code',
    copyCommand: 'Copier la commande',
    codeCopied: 'Code copié.',
    commandCopied: 'Commande copiée.',
    workerCopied: 'Code copié, à coller dans ',
    notCopied: 'Le navigateur a refusé de copier.',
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

/**
 * Firefox inserts text at the wrong place when the cursor was next to an element which is gone.
 *
 * @param {HTMLElement} code
 */
const moveCursorIntoText = (code) => {
  const selection = getSelection();
  let node = selection.isCollapsed && selection.anchorNode === code && code.childNodes[selection.anchorOffset - 1];

  while (node?.lastChild) {
    node = node.lastChild;
  }

  if (node?.nodeType === Node.TEXT_NODE) {
    selection.collapse(node, node.length);
  }
};

/** @param {HTMLElement} element */
const getLabels = (element) => LABELS[element.closest('[lang]')?.lang.split('-')[0]] ?? LABELS.en;

/**
 * Buttons have the same text from one example to another: the title tells them apart.
 *
 * @param {HTMLElement} element
 * @param {string} label
 * @returns {string} What assistive technologies call it
 */
const getName = (element, label) => [label, element.querySelector('.title')?.textContent].filter(Boolean).join(' ');

/**
 * The bar below the code: what to do with it elsewhere on the left, and what to do with it here on the right.
 *
 * @param {HTMLElement} element
 * @param {{ getWorker?: () => Promise<string> }} options
 */
const createToolbar = (element, { getWorker }) => {
  const labels = getLabels(element);
  const command = element.nextElementSibling?.matches('.interactive-command') && element.nextElementSibling.querySelector('pre').textContent;
  const status = createElement('span', { className: 'interactive-status', role: 'status' });
  const actions = createElement('div', { className: 'interactive-actions', hidden: true });
  const opener = createElement('button', { type: 'button', onclick: () => toggle(), ariaLabel: getName(element, labels.elsewhere) }, labels.elsewhere);

  const toggle = () => {
    actions.hidden = !actions.hidden;
    opener.setAttribute('aria-expanded', !actions.hidden);
  };

  /**
   * @param {string} label
   * @param {() => string|Promise<string>} getText
   * @param {() => (string|Node)[]} onCopied
   */
  const addCopy = (label, getText, onCopied) => {
    const onclick = async () => {
      toggle();
      opener.focus();
      status.replaceChildren();

      try {
        // Safari refuses to copy after having waited for something, unless the clipboard waits too
        const text = Promise.resolve(getText()).then(text => new Blob([text], { type: 'text/plain' }));
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text })]);
        status.replaceChildren(...onCopied());
      }
      catch {
        status.replaceChildren(createElement('span', { className: 'interactive--error', role: 'alert' }, labels.notCopied));
      }
    };

    actions.append(createElement('button', { type: 'button', onclick }, label));
  };

  if (getWorker) {
    addCopy(labels.cloudflare, getWorker, () => {
      // The link remains when the browser blocks the new tab, or to open it again
      const tab = window.open(PLAYGROUND, '_blank');

      if (tab) {
        tab.opener = null;
      }

      return [labels.workerCopied, createElement('a', { href: PLAYGROUND, target: '_blank', rel: 'noopener' }, 'Cloudflare')];
    });
  }

  addCopy(labels.copyCode, () => getSource(element.querySelector('code')), () => [labels.codeCopied]);

  if (command) {
    addCopy(labels.copyCommand, () => command.replace(/^\$ /gm, ''), () => [labels.commandCopied]);
  }

  opener.setAttribute('aria-expanded', false);

  return createElement('div', { className: 'interactive-toolbar' }, createElement('div', { className: 'interactive-menu' }, opener, actions), status);
};

/** @param {HTMLElement} element */
const makeInteractive = (element) => {
  const code = element.querySelector('code');
  const getOption = (name) => element.className.match(new RegExp(`(?:^|\\s)interactive--${name}(\\S+)`))?.[1];
  const labels = getLabels(element);
  const packages = getOption('packages--');
  const packagesURL = packages && new URL(`packages/${encodeURIComponent(packages)}.js`, import.meta.url).href;
  const isEndpoint = element.classList.contains('interactive--endpoint');
  const id = isEndpoint && globalThis.crypto.randomUUID?.();

  const button = createElement('button', { type: 'button', className: 'interactive-run', ariaLabel: getName(element, labels.run) }, labels.run);
  const log = createElement('pre', { className: 'interactive-console', role: 'log', ariaLabel: getName(element, labels.console) });

  /** @type {Worker|undefined} */
  let worker;
  /** @type {HTMLIFrameElement|undefined} */
  let frame;
  /** @type {Map<number, HTMLElement>|undefined} The values at the end of the lines, unless the code has changed since */
  let values;
  /** @type {{ promise: Promise<number>, resolve: (port: number) => void }|undefined} */
  let listening;

  const removeValues = () => {
    values?.forEach(value => value.remove());
    values = undefined;
  };

  /** @param {{ text: string, error: boolean, alert?: boolean, line: number|null }} output */
  const display = ({ text, error, alert, line }) => {
    log.append(createElement('samp', { className: error ? 'interactive--error' : '', role: alert ? 'alert' : null }, `${text}\n`));

    // Otherwise, Safari does not let the keyboard scroll it
    if (log.scrollHeight > log.clientHeight) {
      log.tabIndex = 0;
    }

    if (line === null || !values) {
      return;
    }

    const value = values.get(line) ?? createElement('samp', { className: 'interactive-value', contentEditable: 'false' });

    value.append(values.has(line) ? `\n${text}` : text);
    value.classList.toggle('interactive-value--block', value.textContent.includes('\n'));
    value.classList.toggle('interactive--error', error);
    values.set(line, value);
    insertValue(code, line, value);
  };

  /** @param {number} port */
  const preview = async (port) => {
    if (!id || !navigator.serviceWorker) {
      return display({ text: labels.noPreview, error: true, alert: true, line: null });
    }

    const current = worker;
    await startPreviews();

    // The code may have been executed again in the meantime
    if (current === worker) {
      servers.set(id, (request, reply) => current.postMessage({ ...request, type: 'request', port }, [reply]));
      frame = createElement('iframe', { className: 'interactive-preview', title: getName(element, labels.preview) });
      frame.src = new URL(`preview/${id}/`, import.meta.url);
      log.after(frame);
    }
  };

  const run = () => {
    const source = getSource(code);

    worker?.terminate();
    frame?.remove();
    removeValues();
    // Not while the code is being edited: Safari would lose the position of the cursor
    code.normalize();
    log.replaceChildren();
    log.removeAttribute('tabindex');
    toolbar.after(log);

    values = new Map();
    listening = {};
    listening.promise = new Promise(resolve => listening.resolve = resolve);

    worker = new Worker(new URL('worker.js', import.meta.url));
    worker.onerror = ({ message }) => display({ text: message ?? 'Worker error', error: true, alert: true, line: null });
    worker.onmessage = ({ data }) => {
      if (data.type === 'output') {
        display({ error: false, ...data });
      }
      else if (data.type === 'overflow') {
        worker.terminate();
        display({ text: labels.overflow, error: true, alert: true, line: null });
      }
      else if (data.type === 'listening' && isEndpoint) {
        listening.resolve(data.port);
        preview(data.port);
      }
    };
    worker.postMessage({
      type: 'run',
      source: isEndpoint ? ensureListening(source) : source,
      version: getOption('runtime--node-'),
      packages: packagesURL,
    });
  };

  /** @returns {Promise<string>} */
  const getWorker = async () => {
    const source = ensureListening(getSource(code));
    const response = packagesURL && await fetch(packagesURL);
    let port = findPort(source);

    // Otherwise, only the server knows
    if (!port) {
      listening ?? run();
      port = await listening.promise;
    }

    return toCloudflare(source, { port, packages: response?.ok ? await response.text() : undefined });
  };

  const toolbar = createToolbar(element, { getWorker: isEndpoint ? getWorker : undefined });

  button.addEventListener('click', run);
  toolbar.append(button);
  element.append(toolbar);

  try {
    code.contentEditable = 'plaintext-only';
    code.spellcheck = false;
    code.role = 'textbox';
    code.ariaMultiLine = 'true';
    code.ariaLabel = getName(element, labels.code);
    // Values are out of date as soon as the code changes.
    // Firefox does not move the cursor properly around them, hence `keydown`
    for (const name of ['keydown', 'beforeinput']) {
      code.addEventListener(name, ({ key, ctrlKey, metaKey }) => {
        const isHarmless = ['Tab', 'Shift', 'Control', 'Alt', 'Meta'].includes(key) || ((ctrlKey || metaKey) && key === 'c');

        if (values?.size && !isHarmless) {
          removeValues();
          moveCursorIntoText(code);
        }
      });
    }
  }
  catch {
    // This browser is not able to edit plain text: the code still runs
  }
};

document.querySelectorAll('.interactive--javascript').forEach(makeInteractive);
// The examples which a browser cannot execute
document.querySelectorAll('.interactive:not(.interactive--javascript)').forEach(element => element.append(createToolbar(element, {})));

// Like any menu, it is closed by clicking elsewhere, or with the Escape key
const getOpeners = () => [...document.querySelectorAll('.interactive-menu > [aria-expanded="true"]')];

document.addEventListener('click', ({ target }) => {
  getOpeners().filter(opener => !opener.parentNode.contains(target)).forEach(opener => opener.click());
});

document.addEventListener('keydown', ({ key }) => {
  if (key === 'Escape') {
    getOpeners().forEach(opener => {
      opener.click();
      opener.focus();
    });
  }
});

document.body.dataset.interactiveRuntime = 'loaded';
