'use strict';

const {dirname, join, resolve} = require('path');
const {copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync} = require('fs');

const {bundle, getBundleName, listDependencies} = require('./src/packages.js');
const css = readFileSync(join(__dirname, 'src', 'style.css')).toString();

const DEFAULT_ASSETS_DIR = 'interactive-runner';

const isInteractive = (type) => {
  return (block) => block.isAttribute('language', type) && block.isOption('interactive');
};

/**
 * @param {object} doc
 * @param {string} message
 */
function warnAuthor (doc, message) {
  // Asciidoctor.js 1.5 does not have a logger
  const logger = doc.getLogger ? doc.getLogger() : console;
  logger.warn(`interactive-runner: ${message}`);
}

/**
 * `fs.mkdirSync()` does not create the parent directories before Node 10.12.
 *
 * @param {string} directory
 */
function makeDirectory (directory) {
  if (!existsSync(directory)) {
    makeDirectory(dirname(directory));
    mkdirSync(directory);
  }
}

/**
 * Displays how to execute the example with Node, below its code.
 *
 * @param {{ parseContent: (parent: object, content: string) => void }} processor
 * @param {object} block
 * @param {string} [command]
 */
function insertCommand (processor, block, command) {
  // The title of an example is the path of its file. Otherwise, there is no file to execute
  if (!command || !/^[\w./-]+\.m?js$/.test(block.title)) {
    return;
  }

  const {blocks} = block.getParent();

  // `{file}` aside, attributes are replaced later on: their value may differ from one chapter to another
  processor.parseContent(block.getParent(), `[subs="+attributes",role="interactive-command"]\n----\n${command.replace(/{file}/g, block.title)}\n----`);
  blocks.splice(blocks.indexOf(block) + 1, 0, blocks.pop());
}

const interactiveRunnerTreeProcessor = function(){
  const self = this;
  self.process(function(doc){
    doc.findBy({ context: 'listing' }, isInteractive('javascript'))
      .forEach(block => {
        const {packages, unsupported} = listDependencies(block.getSource());
        const isEndpoint = block.isOption('endpoint');
        const warn = (reason) => {
          const title = block.getTitle() || block.getSource().split('\n')[0];
          warnAuthor(doc, `'${title}' cannot be executed in a web browser, as ${reason}`);
        };

        insertCommand(self, block, doc.getAttribute('runner-command'));
        block.addRole('interactive');

        // An example which is executed has to behave as it does with Node. Otherwise, it can only be copied
        if (unsupported.length && !isEndpoint) {
          return warn(`it relies on ${unsupported.join(', ')}`);
        }

        if (packages.length) {
          try {
            const {code, unsupported} = bundle(packages, doc.getBaseDir());

            if (unsupported.length && !isEndpoint) {
              return warn(`${packages.join(', ')} relies on ${unsupported.join(', ')}`);
            }

            block.addRole(`interactive--packages--${getBundleName(packages)}`);
            block.setAttribute('interactive-packages', code);
          }
          catch (error) {
            const reasons = (error.errors || [error]).map(({text, message}) => text || message);
            // A package can have hundreds of them
            const others = reasons.splice(3).length;
            return warn(`${packages.join(', ')} cannot be bundled (${reasons.join('; ')}${others ? `; and ${others} more` : ''})`);
          }
        }

        // Servers are not executed in the browser
        block.addRole(isEndpoint ? 'interactive--endpoint' : 'interactive--javascript');
      });
  });
};

/** @returns {string|undefined} Asciidoctor does not know it when it converts a string */
function getOutDir (doc) {
  const outDir = doc.getAttribute('runner-outdir');

  if (outDir) {
    return resolve(doc.getBaseDir(), outDir);
  }

  // Asciidoctor.js 1.5 has an object to represent a missing value
  return [doc.getAttribute('outdir'), doc.getOptions().to_dir].find(dir => dir && typeof dir === 'string');
}

/**
 * Copies the runtime and the npm packages next to the HTML document.
 *
 * @param {string} directory
 * @param {object[]} blocks
 */
function writeAssets (directory, blocks) {
  const dist = join(__dirname, 'dist');

  makeDirectory(join(directory, 'packages'));
  readdirSync(dist).forEach(file => copyFileSync(join(dist, file), join(directory, file)));

  blocks.filter(block => block.isAttribute('interactive-packages')).forEach(block => {
    const {packages} = listDependencies(block.getSource());
    writeFileSync(join(directory, 'packages', `${getBundleName(packages)}.js`), block.getAttribute('interactive-packages'));
  });
}

const interactiveRunnerDocinfoProcessor = function(){
  const self = this;
  self.process(function(doc){
    const blocks = doc.findBy({ context: 'listing' }, isInteractive('javascript'));

    if (blocks.length === 0 || doc.backend !== 'html5') {
      return '';
    }

    const assetsDir = doc.getAttribute('runner-assetsdir') || DEFAULT_ASSETS_DIR;
    const outDir = getOutDir(doc);

    if (outDir) {
      writeAssets(resolve(outDir, assetsDir), blocks);
    }
    else {
      warnAuthor(doc, 'set the `runner-outdir` attribute to tell where the HTML document is saved');
    }

    return `<style type="text/css" class="extension-interactive-runner">${css}</style>
<script class="extension-interactive-runner" type="module" src="${encodeURI(assetsDir)}/client.js"></script>`;
  });
};

module.exports = function (registry) {
  registry.treeProcessor(interactiveRunnerTreeProcessor)
  registry.docinfoProcessor(interactiveRunnerDocinfoProcessor)
}

module.exports.register = function register (registry) {
  if (typeof registry.register === 'function') {
    registry.register(function () {
      this.treeProcessor(interactiveRunnerTreeProcessor)
      this.docinfoProcessor(interactiveRunnerDocinfoProcessor)
    })
  }

  return registry
};
