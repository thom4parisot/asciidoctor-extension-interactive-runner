'use strict';

const {join, resolve} = require('path');
const {copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync} = require('fs');

const {bundle, getBundleName, listDependencies} = require('./src/packages.js');
const css = readFileSync(join(__dirname, 'src', 'style.css')).toString();

// The default version of the runner is based on the version of Node running this code
const DEFAULT_NODE_VERSION = process.version.split('.').shift();
const DEFAULT_ASSETS_DIR = 'interactive-runner';

const isInteractive = (type) => {
  return (block) => block.isAttribute('language', type) && block.isOption('interactive');
};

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
        const nodeVersion = doc.getAttribute('runner-node') || DEFAULT_NODE_VERSION;
        const {packages, unsupported} = listDependencies(block.getSource());

        insertCommand(self, block, doc.getAttribute('runner-command'));
        block.addRole('interactive');

        // An example which is executed has to behave as it does with Node. Otherwise, it can only be copied
        if (unsupported.length) {
          const title = block.getTitle() || block.getSource().split('\n')[0];
          doc.getLogger().warn(`interactive-runner: '${title}' cannot be executed, as ${unsupported.join(', ')} cannot run in a web browser`);
          return;
        }

        block.addRole('interactive--javascript');
        block.addRole(`interactive--runtime--node-${nodeVersion}`);
        block.setAttribute('runtime', 'browser');

        if (block.isOption('endpoint')) {
          block.addRole('interactive--endpoint');
        }

        if (packages.length) {
          block.addRole(`interactive--packages--${getBundleName(packages)}`);
        }
      });
  });
};

/** @returns {string|undefined} Asciidoctor does not know it when it converts a string */
function getOutDir (doc) {
  const outDir = doc.getAttribute('runner-outdir');

  return outDir
    ? resolve(doc.getBaseDir(), outDir)
    : doc.getAttribute('outdir') || doc.getOptions().to_dir;
}

/** `fs.cpSync()` does not exist before Node 16 */
function copyDirectory (source, destination) {
  mkdirSync(destination, { recursive: true });

  readdirSync(source, { withFileTypes: true }).forEach(entry => {
    const copy = entry.isDirectory() ? copyDirectory : copyFileSync;
    copy(join(source, entry.name), join(destination, entry.name));
  });
}

/**
 * Copies the runtime and the npm packages next to the HTML document.
 *
 * @param {string} directory
 * @param {string[][]} packagesList
 * @param {{ resolveDir: string, logger: { warn: (message: string) => void } }} options
 */
function writeAssets (directory, packagesList, {resolveDir, logger}) {
  copyDirectory(join(__dirname, 'dist'), directory);

  if (packagesList.length) {
    mkdirSync(join(directory, 'packages'), { recursive: true });
  }

  new Map(packagesList.map(packages => [getBundleName(packages), packages])).forEach((packages, name) => {
    try {
      writeFileSync(join(directory, 'packages', `${name}.js`), bundle(packages, resolveDir));
    }
    catch (error) {
      const reasons = (error.errors || [error]).map(({text, message}) => text || message);
      logger.warn(`interactive-runner: cannot bundle ${packages.join(', ')} (${reasons.join('; ')})`);
    }
  });
}

const interactiveRunnerDocinfoProcessor = function(){
  const self = this;
  self.process(function(doc){
    const blocks = doc.findBy({ context: 'listing' }, isInteractive('javascript'));

    if (blocks.length === 0 || doc.backend !== 'html5') {
      return '';
    }

    const logger = doc.getLogger();
    const assetsDir = doc.getAttribute('runner-assetsdir') || DEFAULT_ASSETS_DIR;
    const outDir = getOutDir(doc);

    if (outDir) {
      const packagesList = blocks
        .filter(block => block.isAttribute('runtime', 'browser'))
        .map(block => listDependencies(block.getSource()).packages)
        .filter(({length}) => length);
      writeAssets(resolve(outDir, assetsDir), packagesList, { resolveDir: doc.getBaseDir(), logger });
    }
    else {
      logger.warn('interactive-runner: set the `runner-outdir` attribute to tell where the HTML document is saved');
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
