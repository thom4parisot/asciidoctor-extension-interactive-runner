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
  await example.getByText('Try elsewhere').click();
  await example.getByRole('button', { name }).click();
  await example.getByRole('status').getByText('copied').waitFor();
  assert.strictEqual(await example.getByRole('button', { name }).isVisible(), false);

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
    await example.locator('.interactive-value').nth(3).waitFor();

    assert.deepStrictEqual(await example.locator('.interactive-value').allTextContents(), [
      '2',
      `{ names: [ 'Batman', 'Thor' ], nested: { a: { b: [Object] } } }`,
      'Batman\nThor',
      'oops',
    ]);

    // Each value follows the line which displays it
    const lines = (await example.locator('code').textContent()).split('\n');
    assert.match(lines[1], /^console\.log\(names\.length\);.+2$/);
    assert.match(lines[2], /c: 1 } } } }\);\{ names/);
    assert.match(lines[7], /^console\.error\('oops'\);oops$/);

    // The console displays everything, in the order of execution
    assert.strictEqual(
      await example.getByRole('log').textContent(),
      `2\n{ names: [ 'Batman', 'Thor' ], nested: { a: { b: [Object] } } }\nBatman\nThor\noops\n`
    );
  },

  async order (example) {
    await example.locator('.interactive-console samp').nth(2).waitFor();

    const [first, error, second] = await example.locator('.interactive-console samp').allTextContents();
    assert.strictEqual(first, 'first\n');
    assert.match(error, /^TypeError: /);
    assert.strictEqual(second, 'second\n');
    assert.strictEqual(await example.locator('.interactive-value').count(), 3);
  },

  async syntax (example) {
    await example.locator('.interactive-console', { hasText: /^SyntaxError: (?!Failed)/ }).waitFor();
  },

  async errors (example) {
    const log = example.getByRole('log');
    await log.locator('samp').nth(1).waitFor();

    // Same format as Node, whatever the browser is. Columns are not the same though
    const [error, notFound] = await log.locator('samp').allTextContents();
    assert.match(error, /^RangeError: Oops!\n    at fail \(\/home\/example\/index\.js:4:\d+\)\n    at (Object\.<anonymous> \()?\/home\/example\/index\.js:8:\d+\)?\n$/);
    assert.match(notFound, /^\[Error: ENOENT: no such file or directory, open 'nowhere\.txt'\] \{\n/);
  },

  async silent (example, page) {
    // The console is always there when the code is executed
    await example.getByRole('log').waitFor({ state: 'attached' });
    assert.strictEqual(await example.getByRole('log').textContent(), '');

    // The code can be changed, and executed again
    await example.locator('code').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('console.log(a + 1);');
    await example.locator('.interactive-run').click();
    await example.locator('.interactive-value', { hasText: /^2$/ }).waitFor();

    // Values disappear as soon as they are out of date, and the cursor stays where it is
    await example.locator('code').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('console.log(a + 2);');
    assert.strictEqual(await example.locator('.interactive-value').count(), 0);
    await example.locator('.interactive-run').click();
    await example.locator('.interactive-value', { hasText: /^3$/ }).waitFor();
    assert.deepStrictEqual(await example.locator('.interactive-value').allTextContents(), ['2', '3']);
  },

  async endless (example) {
    await example.locator('.interactive-console', { hasText: 'Stopped: too many outputs.' }).waitFor();
  },

  async node (example) {
    await example.locator('.interactive-console', { hasText: '"version": "1.0.0"' }).waitFor();
    assert.deepStrictEqual(
      (await example.locator('.interactive-value').allTextContents()).slice(0, 4),
      ['index.js', 'tmp\\index.js', `${process.version.split('.')[0]}.0.0`, 'example']
    );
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
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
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

    await example.getByText('Try elsewhere').click();
    assert.deepStrictEqual(await example.getByRole('button').allTextContents(), ['Try elsewhere', 'Copy the code', 'Copy the command']);
    await page.keyboard.press('Escape');
    assert.deepStrictEqual(await example.getByRole('button').allTextContents(), ['Try elsewhere']);
    await example.getByText('Try elsewhere').click();
    await page.locator('#values code').click();
    assert.deepStrictEqual(await example.getByRole('button').allTextContents(), ['Try elsewhere']);

    assert.strictEqual(await copy(example, page, 'Copy the command'), 'cd examples\nnode child_process/ls.js');
    assert.strictEqual(await copy(example, page, 'Copy the code'), `require('child_process');\n\nconsole.log('not executed');`);
  },

  async promises (example) {
    await example.getByRole('log').filter({ hasText: 'after' }).waitFor();
    assert.strictEqual(
      await example.getByRole('log').textContent(),
      `Promise { 'kept' }\nPromise { <pending> } 1\nafter\n`
    );
  },

  async exit (example) {
    await example.getByRole('log').filter({ hasText: 'exit 0' }).waitFor();
    assert.strictEqual(await example.getByRole('log').textContent(), 'later\nexit 0\n');
  },

  async npm (example) {
    await example.locator('.interactive-value', { hasText: 'Pikachu' }).waitFor();
  },

  async requests (example, page) {
    await example.locator('code').fill(`
      const { get, request } = require('http');
      const options = { host: 'localhost', port: ${server.address().port}, path: '/document.html' };

      get(options, response => {
        let html = '';
        response.on('data', data => html += data);
        response.on('end', () => {
          console.log(response.statusCode, html.trim().endsWith('</html>'));
          request({ ...options, method: 'HEAD' }, response => console.log(response.headers['content-type'])).end();
        });
      });
    `);
    await example.locator('.interactive-run').click();
    await example.getByRole('log').getByText('text/html').waitFor();
    assert.strictEqual(await example.getByRole('log').textContent(), '200 true\ntext/html\n');
  },

  async endpoint (example, page) {
    const preview = example.frameLocator('iframe');

    await preview.getByText('GET /').waitFor();
    assert.strictEqual(await preview.locator('body').evaluate(body => getComputedStyle(body).color), 'rgb(0, 0, 255)');

    await preview.getByRole('button').click();
    await preview.getByText('POST /form a=1').waitFor();

    const worker = await copyForCloudflare(example, page);
    assert.match(worker, /^import \{ createRequire \} from 'node:module';\n/);
    assert.match(worker, /\nserver\.listen\(4000, 'localhost'\);\n/);
    assert.match(worker, /\nexport default httpServerHandler\(\{ port: 4000 \}\);\n$/);
  },

  async 'endpoint-npm' (example, page) {
    await example.frameLocator('iframe').getByText('Pikachu').waitFor();

    // The packages are part of what is copied
    const worker = await copyForCloudflare(example, page);
    assert.match(worker, /\nconst server = http\.createServer\(serve\(\(\) => getName\(25\)\)\);\n/);
    assert.match(worker, /\nfunction loadPackages \(require, module\) \{\n[^]+Pikachu/);
  },

  async 'endpoint-exports' (example, page) {
    await example.frameLocator('iframe').getByText('/', { exact: true }).waitFor();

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
      if (id !== 'unsupported') {
        await example.locator('.interactive-run').click();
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
    // Requests to the examples never leave the browser
    assert.deepStrictEqual(unexpectedRequests.filter(url => url !== '/favicon.ico'), []);
  }
  finally {
    server.close();
    rmSync(directory, { recursive: true });
  }
})();
