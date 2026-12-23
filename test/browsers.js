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
    assert.strictEqual(await example.locator('.interactive-console').count(), 0);
    assert.strictEqual(await example.getByRole('status').textContent(), '5 outputs');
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

  async silent (example, page) {
    await example.getByRole('status').filter({ hasText: 'No output' }).waitFor();

    // The code can be changed, and executed again
    await example.locator('code').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('console.log(a + 1);');
    await example.locator('.interactive-run').click();
    await example.locator('.interactive-value', { hasText: /^2$/ }).waitFor();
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

  async unsupported (example) {
    await example.getByText(`Error: 'child_process' cannot run in a web browser`).first().waitFor();
  },

  async npm (example) {
    await example.locator('.interactive-value', { hasText: 'Pikachu' }).waitFor();
  },

  async endpoint (example) {
    const preview = example.frameLocator('iframe');

    await preview.getByText('GET /').waitFor();
    assert.strictEqual(await preview.locator('body').evaluate(body => getComputedStyle(body).color), 'rgb(0, 0, 255)');

    await preview.getByRole('button').click();
    await preview.getByText('POST /form a=1').waitFor();
    assert.strictEqual(await example.getByRole('button', { name: 'Copy for Cloudflare' }).count(), 1);
  },

  async 'endpoint-npm' (example) {
    await example.frameLocator('iframe').getByText('Pikachu').waitFor();
    // Its playground does not install npm packages
    assert.strictEqual(await example.getByRole('button', { name: 'Copy for Cloudflare' }).count(), 0);
  },

  async 'endpoint-exports' (example, page) {
    await example.frameLocator('iframe').getByText('/', { exact: true }).waitFor();

    await page.evaluate(() => {
      navigator.clipboard.writeText = async text => { window.copied = text; };
    });
    await example.getByRole('button', { name: 'Copy for Cloudflare' }).click();
    await example.getByText('Copied').waitFor();

    const worker = await page.evaluate(() => window.copied);
    assert.match(worker, /^import \{ createRequire \} from 'node:module';\n/);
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
      await example.locator('.interactive-run').click();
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
    asciidoctor.convertFile(join(__dirname, 'document.adoc'), { to_dir: directory, safe: 'unsafe', backend: 'html5', attributes: { linkcss: true, stylesheet: '' } });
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
