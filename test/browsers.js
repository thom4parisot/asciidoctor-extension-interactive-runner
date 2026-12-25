'use strict';

const assert = require('assert');
const {mkdtempSync, readFileSync, rmSync} = require('fs');
const {createServer} = require('http');
const {tmpdir} = require('os');
const {extname, join} = require('path');
const playwright = require('playwright');
const asciidoctor = require('@asciidoctor/core')();

require('../index.js').register(asciidoctor.Extensions);

const BROWSERS = (process.env.BROWSERS || 'chromium').split(',');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript' };

const directory = mkdtempSync(join(tmpdir(), 'interactive-runner-'));
const unexpectedRequests = [];

const server = createServer(({url}, response) => {
  try {
    const file = readFileSync(join(directory, decodeURIComponent(url)));
    response.setHeader('Content-Type', TYPES[extname(url)] || 'text/plain');
    response.end(file);
  }
  catch {
    unexpectedRequests.push(url);
    response.statusCode = 404;
    response.end();
  }
});

/**
 * Reads what the menu copies, as browsers do not all let the tests access the clipboard
 *
 * @param {import('playwright').Locator} example
 * @param {import('playwright').Page} page
 * @param {string} name
 */
const copy = async (example, page, name) => {
  await page.evaluate(() => {
    window.ClipboardItem = class {
      constructor (types) {
        this.types = types;
      }
    };
    navigator.clipboard.write = async ([{ types }]) => {
      window.copied = await (await types['text/plain']).text();
    };
  });
  if (name !== 'Copy the code') {
    await example.getByRole('button', { name: 'Other actions' }).click();
  }
  await example.getByRole('button', { name }).click();
  await example.getByRole('status').getByText('copied').waitFor();
  assert.strictEqual(await example.locator('.interactive-actions').isVisible(), false);

  return page.evaluate(() => window.copied);
};

const copyForCloudflare = async (example, page) => {
  await page.context().route('https://workers.cloudflare.com/**', route => route.fulfill({ body: 'playground' }));

  const [playground, worker] = await Promise.all([page.waitForEvent('popup'), copy(example, page, 'Try with Cloudflare')]);
  await playground.waitForURL('https://workers.cloudflare.com/playground');
  await playground.close();

  return worker;
};

/** @type {Object<string, (example: import('playwright').Locator, page: import('playwright').Page) => Promise<void>>} */
const tests = {
  async values (example) {
    await example.getByRole('log').getByText('oops').waitFor();

    // The console displays everything, in the order of execution
    assert.strictEqual(
      await example.getByRole('log').textContent(),
      `2\n{ names: [ 'Batman', 'Thor' ], nested: { a: { b: [Object] } } }\nBatman\nThor\noops\n`
    );
  },

  async order (example) {
    await example.getByRole('alert').waitFor();
    await example.page().waitForTimeout(100);

    // Like Node, the error stops everything
    const [first, error, ...others] = await example.locator('.interactive-console samp').allTextContents();
    assert.strictEqual(first, 'first\n');
    assert.match(error, /^TypeError: /);
    assert.deepStrictEqual(others, []);
  },

  async syntax (example) {
    await example.locator('.interactive-console', { hasText: /^SyntaxError: (?!Failed)/ }).waitFor();
  },

  async errors (example) {
    const log = example.getByRole('log');
    await log.locator('samp').nth(1).waitFor();

    // Same format as Node, whatever the browser is. Columns are not the same though
    const [error, uncaught] = await log.locator('samp').allTextContents();
    assert.match(error, /^RangeError: Oops!\n    at fail \(\/home\/example\/index\.js:2:\d+\)\n    at (Object\.<anonymous> \()?\/home\/example\/index\.js:6:\d+\)?\n$/);
    assert.strictEqual(uncaught, 'Error: Not caught\n');

    await example.locator('code').fill(`console.log(new Error('Oops!').stack);`);
    await example.locator('.interactive-run').click();
    await log.getByText('/home/example/index.js:1:').waitFor();
    assert.doesNotMatch(await log.textContent(), /data:.+Oops/);
  },

  // Like the prompt of Node, an example which does not use the console displays its value
  async object (example) {
    await example.getByRole('log').getByText('title').waitFor();
    assert.strictEqual(await example.getByRole('log').textContent(), `{ title: 'Node.js', published: true }\n`);

    for (const [code, value] of [[`3\n12.3`, '12.3'], [`'Node.js'`, `'Node.js'`], ['let a = 1;\na = 2;', '2'], ['{ let a = 3; a }', '3'], ['undefined', 'undefined'], ['const a = 1;\na = 2;', /^TypeError: /]]) {
      await example.locator('code').fill(code);
      await example.locator('.interactive-run').click();
      await example.getByRole('log').getByText(value).waitFor();
    }

    await example.locator('code').fill(`'use strict';\nconst a = 1;`);
    await example.locator('.interactive-run').click();
    await example.page().waitForTimeout(300);
    assert.strictEqual(await example.getByRole('log').textContent(), '');
  },

  async rejection (example) {
    await example.getByRole('alert').waitFor();
    assert.strictEqual(await example.getByRole('log').textContent(), 'Error: Not caught\n');
  },

  async silent (example, page) {
    await example.getByRole('log').getByText('undefined').waitFor();

    // The code can be changed, and executed again
    await example.locator('code').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('console.log(a + 1);');
    await example.locator('.interactive-run').click();
    await example.getByRole('log').getByText('2').waitFor();

    // As many times as needed
    await example.locator('code').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('console.log(a + 2);');
    await example.locator('.interactive-run').click();
    await example.getByRole('log').getByText('3').waitFor();
    assert.strictEqual(await example.getByRole('log').textContent(), '2\n3\n');
  },

  async endless (example) {
    await example.locator('.interactive-console', { hasText: 'Stopped: too many outputs.' }).waitFor();
  },

  async node (example) {
    await example.getByRole('log').getByText('true').waitFor();
    assert.strictEqual(await example.getByRole('log').textContent(), 'Hello Batman!\nindex.js\ntmp\\index.js\ntrue\n');

    // Readers know why the other modules do not work
    await example.locator('code').fill(`require('fs');`);
    await example.locator('.interactive-run').click();
    await example.getByRole('alert').getByText(`Error: 'fs' cannot run in a web browser`).waitFor();
  },

  async titles (example, page) {
    // Assistive technologies tell apart the buttons of each example, and announce what happens
    await example.getByRole('button', { name: 'Run errors/throw.js', exact: true }).focus();
    await page.keyboard.press('Enter');
    await example.getByRole('alert').getByText('Error: Oops!').waitFor();
    assert.strictEqual(await example.getByRole('button', { name: 'Run' }).evaluate(button => button === document.activeElement), true);
    assert.strictEqual(await example.getByRole('log', { name: 'Console errors/throw.js', exact: true }).count(), 1);
    assert.strictEqual(await example.getByRole('textbox', { name: 'Editable code errors/throw.js', exact: true }).count(), 1);
    assert.strictEqual(await example.getByRole('status').count(), 1);

    // The keyboard is able to scroll the console
    await example.locator('code').fill(`for (let i = 0; i < 90; i++) console.log(i);`);
    // The code, the copy, the menu, then the button
    for (const key of ['Tab', 'Tab', 'Tab', 'Enter']) {
      await page.keyboard.press(key);
    }
    await example.getByRole('log').getByText('89').waitFor();
    await page.keyboard.press('Tab');
    assert.strictEqual(await example.getByRole('log').evaluate(log => log === document.activeElement), true);
  },

  // https://github.com/thom4parisot/asciidoctor-extension-interactive-runner/issues/5
  async admonition (example, page) {
    assert.strictEqual(await page.locator('.admonitionblock #admonition').count(), 1);
    await example.getByRole('log').getByText('true').waitFor();
    assert.strictEqual(await example.getByRole('log').textContent(), '/home/example/index.js\ntrue\n');
    assert.strictEqual(await copy(example, page, 'Copy the command'), 'cd examples\nnode dirname-filename.js');
  },

  async unsupported (example, page) {
    assert.strictEqual(await example.locator('.interactive-run').count(), 0);
    assert.strictEqual(await example.locator('[contenteditable]').count(), 0);
    assert.strictEqual(await page.getByText('$ node child_process/ls.js').isVisible(), false);

    const buttons = example.getByRole('button');
    const more = example.getByRole('button', { name: 'Other actions child_process/ls.js', exact: true });
    assert.strictEqual(await buttons.count(), 2);
    await more.click();
    assert.deepStrictEqual(await buttons.allTextContents(), ['Copy the code', '', 'Copy the command']);
    await page.keyboard.press('Escape');
    assert.strictEqual(await buttons.count(), 2);
    await more.click();
    await page.locator('#values code').click();
    assert.strictEqual(await buttons.count(), 2);

    // Without another action, there is no menu
    assert.deepStrictEqual(await page.locator('#values').getByRole('button').allTextContents(), ['Copy the code', 'Run']);

    assert.strictEqual(await copy(example, page, 'Copy the command'), 'cd examples\nnode child_process/ls.js');
    assert.strictEqual(await copy(example, page, 'Copy the code'), `require('child_process');\n\nconsole.log('not executed');`);
  },

  async promises (example) {
    await example.getByRole('log').filter({ hasText: 'after' }).waitFor();
    assert.strictEqual(
      await example.getByRole('log').textContent(),
      `Promise { [ 'kept' ] }\nPromise { <pending> } 1\nafter\n`
    );
  },

  async npm (example, page) {
    await example.getByRole('log').getByText('Pikachu').waitFor();

    await page.route('**/packages/*.js', route => route.fulfill({ status: 404 }));
    await example.locator('.interactive-run').click();
    await example.getByRole('alert').getByText(/^Error: Cannot load .+\/pokemon\.js \(404\)/).waitFor();
  },

  // Whatever readers type (or paste), it does not have access to the site which publishes the document
  async isolation (example, page) {
    await example.getByRole('log').getByText('Hello').waitFor();
    await example.locator('code').fill(`
      console.log(self.origin, typeof document, typeof localStorage);
      fetch('${page.url()}')
        .then(() => 'site', () => 'no site').then(console.log)
        .then(() => new Promise((resolve, reject) => {
          const request = indexedDB.open('test');
          request.onsuccess = resolve;
          request.onerror = reject;
        }))
        .then(() => 'data', () => 'no data').then(console.log);
    `);
    await example.locator('.interactive-run').click();
    await example.getByRole('log').getByText('data').waitFor();
    assert.strictEqual(await example.getByRole('log').textContent(), 'null undefined undefined\nno site\nno data\n');
  },

  async endpoint (example, page) {
    // Servers are not executed in the browser
    assert.strictEqual(await example.locator('.interactive-run').count(), 0);

    const worker = await copyForCloudflare(example, page);
    assert.match(worker, /^import \{ createRequire \} from 'node:module';\n/);
    assert.match(worker, /\nserver\.listen\(4000, 'localhost'\);\n/);
    assert.match(worker, /\nexport default httpServerHandler\(\{ port: 4000 \}\);\n$/);
  },

  async 'endpoint-npm' (example, page) {
    // The packages are part of what is copied
    const worker = await copyForCloudflare(example, page);
    assert.match(worker, /\nconst server = http\.createServer\(serve\(\(\) => getName\(25\)\)\);\n/);
    assert.match(worker, /\nfunction loadPackages \(require, module\) \{\n[^]+Pikachu/);
  },

  async 'endpoint-exports' (example, page) {
    const worker = await copyForCloudflare(example, page);
    assert.match(worker, /\nmodule\.exports = \(request, response\) => response\.end\(request\.url\);\n/);
    assert.match(worker, /\nexport default httpServerHandler\(\{ port: 8080 \}\);\n$/);
  },
};

async function testBrowser (name, url) {
  const browser = await playwright[name].launch();
  const remaining = Object.entries(tests);
  const failures = [];

  const testExample = async ([id, test]) => {
    const page = await browser.newPage();
    const example = page.locator(`#${id}`);

    page.setDefaultTimeout(10000);

    try {
      await page.goto(url);
      if (!/^(unsupported|endpoint)/.test(id)) {
        await example.locator('.interactive-run').click();
      }
      else {
        await page.locator('body[data-interactive-runtime]').waitFor();
      }
      await test(example, page);
    }
    catch (error) {
      failures.push(`${name}, #${id}: ${error.message}`);
    }
    finally {
      await page.close();
    }
  };

  await Promise.all([1, 2, 3].map(async () => {
    while (remaining.length) {
      await testExample(remaining.shift());
    }
  }));

  console.log(`${name} ${browser.version()}: ${Object.keys(tests).length - failures.length}/${Object.keys(tests).length}`);
  await browser.close();

  return failures;
}

(async () => {
  try {
    asciidoctor.convertFile(join(__dirname, 'document.adoc'), { to_dir: directory, safe: 'unsafe', backend: 'html5', attributes: { linkcss: true, stylesheet: '', 'runner-command': '$ cd examples\n$ node {file}' } });
    await new Promise(resolve => server.listen(0, 'localhost', resolve));

    const url = `http://localhost:${server.address().port}/document.html`;
    const failures = (await Promise.all(BROWSERS.map(name => testBrowser(name, url)))).flat();

    assert.deepStrictEqual(failures, []);
    assert.deepStrictEqual(unexpectedRequests.filter(url => url !== '/favicon.ico'), []);
  }
  finally {
    server.close();
    rmSync(directory, { recursive: true });
  }
})();
