import assert from 'node:assert';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as asciidoctor from '@asciidoctor/core';
import runnerExtension from './index.js';
import {listDependencies} from './src/packages.js';

runnerExtension.register(asciidoctor.Extensions);

let logger;

const resetWarnings = () => {
  logger = asciidoctor.MemoryLogger.create();
  asciidoctor.LoggerManager.setLogger(logger);
};
resetWarnings();

const getWarnings = () => logger.getMessages().map(message => message.getText());

const options = {
  header_footer: true,
  backend: 'html5',
  safe: 'server'
};

var source = `= Document

[source%interactive,javascript]
----
console.log('Hello')
----
`;

var output = await asciidoctor.convert(source, options);
assert.ok(output.match(/<div class="listingblock interactive interactive--javascript">/))
assert.ok(output.match('<style type="text/css" class="extension-interactive-runner">'))
assert.ok(output.match('<script class="extension-interactive-runner" type="module" src="interactive-runner/client.js">'))

var source = `= Document

[source%interactive%endpoint,javascript]
----
const micro = require('micro');
const {random} = require('pokemon');

const server = micro((req, res) => random());

server.listen(4000);
----
`;

var output = await asciidoctor.convert(source, options);
assert.ok(output.match(/<div class="listingblock interactive interactive--packages--micro\+pokemon interactive--endpoint">/))

// The command is displayed below the examples which have a file, whether they are interactive or not
var source = `= Document
:chapterId: chapter-01

[source%interactive,javascript]
.fs/read_file.js
----
console.log('Hello') <1>
----
<1> Callout

[source%interactive,javascript]
.child_process.js
----
require('child_process')
----

:chapterId: chapter-02

[source%interactive,javascript]
.hello.js
----
console.log('Hello')
----

[source%interactive,javascript]
.Not a file
----
console.log('Hello')
----
`;

const getListings = (html) => html.match(/<pre[^]*?<\/pre>/g).map(listing => listing.replace(/<[^>]+>/g, ''));
var output = await asciidoctor.convert(source, Object.assign({ attributes: { 'runner-command': '$ cd $(book dir {chapterId})\n$ node {file}' } }, options));

assert.deepStrictEqual(getListings(output), [
  `console.log('Hello') (1)`,
  '$ cd $(book dir chapter-01)\n$ node fs/read_file.js',
  `require('child_process')`,
  '$ cd $(book dir chapter-01)\n$ node child_process.js',
  `console.log('Hello')`,
  '$ cd $(book dir chapter-02)\n$ node hello.js',
  `console.log('Hello')`,
]);
assert.strictEqual(getListings(await asciidoctor.convert(source, options)).length, 4);
resetWarnings();

// %endpoint without %interactive does not work (why? Good question)
// it's a design thiny that can be revisited
var source = `= Document

[source%endpoint,javascript]
----
const micro = require('micro');
const {random} = require('pokemon');

const server = micro((req, res) => random());

server.listen(4000);
----
`;

var output = await asciidoctor.convert(source, options);
assert.ok(output.match(/<div class="listingblock">/))

var source = `= Document

[source,javascript]
----
console.log('Hello')
----
`;

var output = await asciidoctor.convert(source, options);
assert.ok(output.match(/<div class="listingblock">/))
assert.ok(!output.match('<style type="text/css" class="extension-interactive-runner">'))
assert.ok(!output.match('<script class="extension-interactive-runner"'))


var source = `= Document

[source%interactive,yaml]
----
language: node_js
cache: npm
node_js:
- node
----
`;

var output = await asciidoctor.convert(source, options);
assert.ok(output.match(/<div class="listingblock">/))
assert.ok(!output.match('<style type="text/css" class="extension-interactive-runner">'))
assert.ok(!output.match('<script class="extension-interactive-runner"'))

// Dependencies

assert.deepStrictEqual(listDependencies(`
import chai from 'chai';
require('@scope/setup');
const {readFile} = require('fs');
const {inspect} = require('node:util');
process.exit();
const {exec} = require( 'child_process' );
const local = require('./local.js');
const _ = require('lodash/fp');
`), {
  packages: ['@scope/setup', 'lodash/fp'],
  unsupported: ['child_process', 'fs', 'import', 'process'],
});

// Files next to the HTML document

const directory = mkdtempSync(join(tmpdir(), 'interactive-runner-'));
const input = join(directory, 'document.adoc');
const convertFile = async (content, options) => {
  writeFileSync(input, content);
  resetWarnings();
  await asciidoctor.convertFile(input, { backend: 'html5', ...options });
};

try {
  const listing = (code) => `= Document\n\n[source%interactive,javascript]\n----\n${code}\n----\n`;

  // Without an output directory (nor `safe`), the HTML document is a sibling of the Asciidoc document
  await convertFile(listing(`console.log('Hello')`));
  assert.deepStrictEqual(getWarnings(), []);
  assert.ok(existsSync(join(directory, 'document.html')));
  ['client.js', 'worker.js'].forEach(file => {
    assert.ok(existsSync(join(directory, 'interactive-runner', file)), file);
  });

  // Several documents can share the same files
  const to_dir = join(directory, 'out', 'chapter');
  await convertFile(listing(`console.log('Hello')`), { to_dir, mkdirs: true, safe: 'unsafe', attributes: { 'runner-assetsdir': '../runner' } });
  assert.deepStrictEqual(getWarnings(), []);
  assert.ok(existsSync(join(directory, 'out', 'runner', 'client.js')));
  assert.ok(readFileSync(join(to_dir, 'document.html'), 'utf8').includes('src="../runner/client.js"'));

  // npm packages are looked up from the Asciidoc document, or its base directory
  await convertFile(listing(`require('pokemon')`), { base_dir: import.meta.dirname, safe: 'unsafe' });
  assert.deepStrictEqual(getWarnings(), []);
  assert.ok(existsSync(join(directory, 'interactive-runner', 'packages', 'pokemon.js')));

  // Things which cannot work are said at conversion time
  await convertFile([
    `require('fs')`,
    `process.exit()`,
    `require('micro')`,
    `require('not-installed')`,
    ['a', 'b', 'c', 'd', 'e'].map(name => `require('not-installed-${name}')`).join('\n'),
  ].map(listing).join('\n').replace(/(?!^)= Document/g, ''), { base_dir: import.meta.dirname, safe: 'unsafe' });
  const [builtin, global, npm, notInstalled, severalNotInstalled, ...others] = getWarnings();
  assert.match(builtin, /'require\('fs'\)' cannot be executed in a web browser, as it relies on fs$/);
  assert.match(global, /as it relies on process$/);
  assert.match(npm, /as micro relies on (\w+, )*stream$/);
  assert.match(notInstalled, /as not-installed cannot be bundled \(Could not resolve "not-installed"\)$/);
  assert.match(severalNotInstalled, /\(Could not resolve "not-installed-a"; [^;]+; Could not resolve "not-installed-c"; and 2 more\)$/);
  assert.deepStrictEqual(others, []);
  assert.ok(!readFileSync(join(directory, 'document.html'), 'utf8').includes('interactive--javascript"'));

  resetWarnings();
  await asciidoctor.convert(listing(`console.log('Hello')`), options);
  assert.match(getWarnings().pop(), /set the `runner-outdir` attribute/);

  resetWarnings();
  await asciidoctor.convert(listing(`console.log('Hello')`), { ...options, attributes: { 'runner-outdir': join(directory, 'from-string') } });
  assert.deepStrictEqual(getWarnings(), []);
  assert.ok(existsSync(join(directory, 'from-string', 'interactive-runner', 'client.js')));
}
finally {
  rmSync(directory, { recursive: true });
}
