import { findPort, PLAYGROUND, toCloudflare } from './endpoint.mjs';

const LABELS = {
  en: {
    run: 'Run',
    code: 'Editable code',
    console: 'Console',
    overflow: 'Stopped: too many outputs.',
    more: 'Other actions',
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
    more: 'Autres actions',
    cloudflare: 'Essayer dans Cloudflare',
    copyCode: 'Copier le code',
    copyCommand: 'Copier la commande',
    codeCopied: 'Code copié.',
    commandCopied: 'Commande copiée.',
    workerCopied: 'Code copié, à coller dans ',
    notCopied: 'Le navigateur a refusé de copier.',
  },
};

const createElement = (name, properties, ...children) => {
  const element = Object.assign(document.createElement(name), properties);
  element.append(...children);
  return element;
};

/**
 * @param {HTMLElement} code
 * @returns {string} The source code, without the callouts
 */
const getSource = (code) => {
  const copy = code.cloneNode(true);
  copy.querySelectorAll('.conum + b, .conum').forEach(element => element.remove());

  return copy.textContent.replace(/[ \t]*\/\/[ \t]*(?:\(\d+\)[ \t]*)*$/gm, '');
};

/**
 * @param {HTMLElement} element
 * @returns {Promise<string|undefined>} The npm packages of the example, bundled at conversion time
 */
const getPackages = async (element) => {
  const name = element.className.match(/(?:^|\s)interactive--packages--(\S+)/)?.[1];

  if (!name) {
    return;
  }

  const url = new URL(`packages/${encodeURIComponent(name)}.js`, import.meta.url);
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`Cannot load ${url} (${response.status})`);
  }

  return response.text();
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
 * The bar below the code: copy it on the left, along with a menu of the other actions, and execute it on the right.
 *
 * @param {HTMLElement} element
 * @returns {HTMLElement}
 */
const createToolbar = (element) => {
  const labels = getLabels(element);
  const command = element.nextElementSibling?.matches('.interactive-command') && element.nextElementSibling.querySelector('pre').textContent;
  const status = createElement('span', { className: 'interactive-status', role: 'status' });
  const actions = createElement('div', { className: 'interactive-actions', hidden: true });
  const opener = createElement('button', { type: 'button', onclick: () => toggle(), ariaLabel: getName(element, labels.more) });

  const toggle = () => {
    actions.hidden = !actions.hidden;
    opener.setAttribute('aria-expanded', !actions.hidden);
  };

  /**
   * @param {string} label
   * @param {() => string|Promise<string>} getText
   * @param {() => (string|Node)[]} onCopied
   * @returns {HTMLButtonElement}
   */
  const createCopy = (label, getText, onCopied) => {
    const onclick = async () => {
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

    return createElement('button', { type: 'button', onclick }, label);
  };

  const getCode = () => getSource(element.querySelector('code'));

  if (element.classList.contains('interactive--endpoint') && findPort(getCode())) {
    const getWorker = async () => toCloudflare(getCode(), await getPackages(element));

    actions.append(createCopy(labels.cloudflare, getWorker, () => {
      // The link remains when the browser blocks the new tab, or to open it again
      const tab = window.open(PLAYGROUND, '_blank');

      if (tab) {
        tab.opener = null;
      }

      return [labels.workerCopied, createElement('a', { href: PLAYGROUND, target: '_blank', rel: 'noopener' }, 'Cloudflare')];
    }));
  }

  if (command) {
    actions.append(createCopy(labels.copyCommand, () => command.replace(/^\$ /gm, ''), () => [labels.commandCopied]));
  }

  opener.setAttribute('aria-expanded', false);
  // Any action closes the menu
  actions.addEventListener('click', () => {
    toggle();
    opener.focus();
  });

  const copy = createCopy(labels.copyCode, getCode, () => [labels.codeCopied]);
  copy.ariaLabel = getName(element, labels.copyCode);

  const menu = createElement('div', { className: 'interactive-menu' }, copy, ...(actions.hasChildNodes() ? [opener, actions] : []));

  return createElement('div', { className: 'interactive-toolbar' }, menu, status);
};

/** @param {HTMLElement} element */
const makeInteractive = (element) => {
  const labels = getLabels(element);
  const code = element.querySelector('code');
  const toolbar = createToolbar(element);
  const log = createElement('pre', { className: 'interactive-console', role: 'log', ariaLabel: getName(element, labels.console) });

  /** @type {Worker|undefined} */
  let worker;
  let isStarting = false;

  /** @param {{ text: string, error?: boolean, alert?: boolean }} output */
  const display = ({ text, error, alert }) => {
    log.append(createElement('samp', { className: error ? 'interactive--error' : '', role: alert ? 'alert' : null }, `${text}\n`));

    // Otherwise, Safari does not let the keyboard scroll it
    if (log.scrollHeight > log.clientHeight) {
      log.tabIndex = 0;
    }
  };

  const run = async () => {
    // Firefox crashes when a worker is terminated before it has started, with a double click for example
    if (isStarting) {
      return;
    }

    isStarting = true;
    worker?.terminate();
    log.replaceChildren();
    log.removeAttribute('tabindex');
    toolbar.after(log);

    // Browsers isolate a worker which has such a URL: the code does not have access to the cookies nor the data of the site
    worker = new Worker(`data:text/javascript,importScripts(${encodeURIComponent(JSON.stringify(new URL('worker.js', import.meta.url)))})`);
    worker.onerror = ({ message }) => {
      isStarting = false;
      display({ text: message ?? 'Worker error', error: true, alert: true });
    };
    worker.onmessage = ({ data }) => {
      if (data.type === 'ready') {
        isStarting = false;
        return;
      }

      const output = data.type === 'overflow' ? { text: labels.overflow, error: true, alert: true } : data;

      // An alert is always the last output
      if (output.alert) {
        worker.terminate();
      }

      display(output);
    };

    const current = worker;
    const source = getSource(code);

    try {
      current.postMessage({ source, packages: await getPackages(element) });
    }
    catch (error) {
      display({ text: String(error), error: true, alert: true });
    }
  };

  toolbar.append(createElement('button', { type: 'button', className: 'interactive-run', onclick: run, ariaLabel: getName(element, labels.run) }, labels.run));

  try {
    code.contentEditable = 'plaintext-only';
    code.spellcheck = false;
    code.role = 'textbox';
    code.ariaMultiLine = 'true';
    code.ariaLabel = getName(element, labels.code);
  }
  catch {
    // This browser is not able to edit plain text: the code still runs
  }

  return toolbar;
};

document.querySelectorAll('.interactive').forEach(element => {
  const isExecutable = element.classList.contains('interactive--javascript');
  element.append(isExecutable ? makeInteractive(element) : createToolbar(element));
});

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
