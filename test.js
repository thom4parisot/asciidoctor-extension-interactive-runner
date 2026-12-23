'use strict';

const assert = require('assert');
const {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} = require('fs');
const {tmpdir} = require('os');
const {join} = require('path');
const asciidoctor = require('@asciidoctor/core')();
const runnerExtension = require('./index.js');

const {listDependencies} = require('./src/packages.js');

runnerExtension.register(asciidoctor.Extensions);

let logger;

const resetWarnings = () => {
  logger = asciidoctor.MemoryLogger.create();
  asciidoctor.LoggerManager.setLogger(logger);
};
resetWarnings();

// `match()` does not exist in Node 10
const match = (text, pattern) => assert.ok(pattern.test(text), `${text} does not match ${pattern}`);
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

var output = asciidoctor.convert(source, options);
assert.ok(output.match(/<div class="listingblock interactive interactive--javascript interactive--runtime--node-v\d+">/))
assert.ok(output.match('<style type="text/css" class="extension-interactive-runner">'))
assert.ok(output.match('<script class="extension-interactive-runner" type="module" src="interactive-runner/client.js">'))

var source = `= Document
:runner-node: v9

[source%interactive,javascript]
----
console.log('Hello')
----
`;

var output = asciidoctor.convert(source, options);
assert.ok(output.match(/<div class="listingblock interactive interactive--javascript interactive--runtime--node-v9">/))

var source = `= Document

[source%interactive%endpoint,javascript]
----
const micro = require('micro');
const {random} = require('pokemon');

const server = micro((req, res) => random());

server.listen(4000);
----
`;

var output = asciidoctor.convert(source, options);
assert.ok(output.match(/<div class="listingblock interactive interactive--javascript interactive--runtime--node-v\d+ interactive--endpoint interactive--packages--micro\+pokemon">/))

// The command is displayed below the examples which have a file, whether they are interactive or not
var source = `= Document
:chapterId: chapter-01

[source%interactive,javascript]
.fs/read_file.js
----
console.log('Hello') // <1>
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
var output = asciidoctor.convert(source, Object.assign({ attributes: { 'runner-command': '$ cd $(book dir {chapterId})\n$ node {file}' } }, options));

assert.deepStrictEqual(getListings(output), [
  `console.log('Hello') // (1)`,
  '$ cd $(book dir chapter-01)\n$ node fs/read_file.js',
  `require('child_process')`,
  '$ cd $(book dir chapter-01)\n$ node child_process.js',
  `console.log('Hello')`,
  '$ cd $(book dir chapter-02)\n$ node hello.js',
  `console.log('Hello')`,
]);
assert.strictEqual(getListings(asciidoctor.convert(source, options)).length, 4);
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

var output = asciidoctor.convert(source, options);
assert.ok(output.match(/<div class="listingblock">/))

var source = `= Document

[source,javascript]
----
console.log('Hello')
----
`;

var output = asciidoctor.convert(source, options);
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

var output = asciidoctor.convert(source, options);
assert.ok(output.match(/<div class="listingblock">/))
assert.ok(!output.match('<style type="text/css" class="extension-interactive-runner">'))
assert.ok(!output.match('<script class="extension-interactive-runner"'))

// Dependencies

assert.deepStrictEqual(listDependencies(`
import fp, {camelCase} from 'lodash/fp';
import * as path from "node:path";
import '@scope/setup';
const {readFile} = require('fs/promises');
const {exec} = require( 'child_process' );
const local = require('./local.js');
const _ = require('lodash/fp');
`), {
  packages: ['@scope/setup', 'lodash/fp'],
  unsupported: ['child_process'],
});

// Files next to the HTML document

const directory = mkdtempSync(join(tmpdir(), 'interactive-runner-'));
const input = join(directory, 'document.adoc');
const convertFile = (content, options) => {
  writeFileSync(input, content);
  resetWarnings();
  asciidoctor.convertFile(input, { backend: 'html5', ...options });
};

try {
  const listing = (code) => `= Document\n\n[source%interactive,javascript]\n----\n${code}\n----\n`;

  // Without an output directory (nor `safe`), the HTML document is a sibling of the Asciidoc document
  convertFile(listing(`console.log('Hello')`));
  assert.deepStrictEqual(getWarnings(), []);
  assert.ok(existsSync(join(directory, 'document.html')));
  ['client.js', 'worker.js', 'sw.js'].forEach(file => {
    assert.ok(existsSync(join(directory, 'interactive-runner', file)), file);
  });

  // Several documents can share the same files
  const to_dir = join(directory, 'out', 'chapter');
  convertFile(listing(`console.log('Hello')`), { to_dir, mkdirs: true, safe: 'unsafe', attributes: { 'runner-assetsdir': '../runner' } });
  assert.deepStrictEqual(getWarnings(), []);
  assert.ok(existsSync(join(directory, 'out', 'runner', 'client.js')));
  assert.ok(readFileSync(join(to_dir, 'document.html'), 'utf8').includes('src="../runner/client.js"'));

  // npm packages are looked up from the Asciidoc document, or its base directory
  convertFile(listing(`require('micro')`), { base_dir: __dirname, safe: 'unsafe' });
  assert.deepStrictEqual(getWarnings(), []);
  assert.ok(existsSync(join(directory, 'interactive-runner', 'packages', 'micro.js')));

  // Things which cannot work are said at conversion time
  convertFile(`${listing(`require('not-installed')`)}\n[source%interactive,javascript]\n----\nrequire('tls')\n----\n`);
  const [unsupported, notInstalled, ...others] = getWarnings();
  match(unsupported, /cannot be executed, as tls cannot run in a web browser/);
  assert.strictEqual(readFileSync(join(directory, 'document.html'), 'utf8').match(/class="listingblock interactive interactive--javascript /g).length, 1);
  match(notInstalled, /cannot bundle not-installed \(Could not resolve "not-installed"/);
  assert.deepStrictEqual(others, []);

  resetWarnings();
  asciidoctor.convert(listing(`console.log('Hello')`), options);
  match(getWarnings().pop(), /set the `runner-outdir` attribute/);

  resetWarnings();
  asciidoctor.convert(listing(`console.log('Hello')`), { ...options, attributes: { 'runner-outdir': join(directory, 'from-string') } });
  assert.deepStrictEqual(getWarnings(), []);
  assert.ok(existsSync(join(directory, 'from-string', 'interactive-runner', 'client.js')));
}
finally {
  // It does not exist in Node 10
  if (rmSync) {
    rmSync(directory, { recursive: true });
  }
}
