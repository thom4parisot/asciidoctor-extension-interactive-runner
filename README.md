# Asciidoctor Interactive Runner [![.github/workflows/test.yml](https://github.com/thom4parisot/asciidoctor-extension-interactive-runner/actions/workflows/test.yml/badge.svg)](https://github.com/thom4parisot/asciidoctor-extension-interactive-runner/actions/workflows/test.yml)

> Transform static Asciidoc code listings into **interactive playgrounds** in web browsers. Turn them into microservices too!

Target the code listings with the `%interactive` option and you're almost done!

The code runs **in the web browser of the reader**: there is no third-party service, no account, and nothing to host but static files. It is isolated from the site which publishes the document: it does not have access to its pages, its cookies, nor its data.

![](demo.png)

At the moment, the extension is only compatible with **JavaScript** source code.

# Install

Documents can be converted with Node 10 and later.

```bash
npm install @asciidoctor/core asciidoctor-extension-interactive-runner
```

# Usage

## Turning listings into interactive playgrounds

Add the `%interactive` option to a source element, combined with the `javascript` language syntax.

```adoc
[source%interactive,javascript]
----
const {camelCase} = require('lodash');

console.log(camelCase('get content'));  // <1>
----
<1> Now you can see the output of this line in the browser.
```

A bar is displayed below the code. Its button executes the code, whose console is displayed below. An example which does not use the console displays its value, as the prompt of Node does. Readers can change the code, and run it again.

Another button copies the code. The arrow next to it displays the other actions, if any: copy [the command which executes the example](#terminal), or [try it with Cloudflare](#http-servers).

An example which is executed behaves as it does with Node, even when readers change it. Listings which rely on something a web browser does not have, such as `fs` or `process`, do not have the button to execute them: their code can only be copied. The conversion warns about them.

## npm packages

Packages are bundled when the document is converted. Install them next to your Asciidoc document, as you would do to run the example with Node:

```bash
npm install lodash
```

## HTTP servers

Servers are not executed in the browser. The extra option `%endpoint` adds "Try with Cloudflare" to the menu: it copies the code as a [Cloudflare Worker][], and opens the [Cloudflare playground][] to paste it. The npm packages are part of what is copied.

```adoc
[source%interactive%endpoint,javascript]
----
const http = require('http');
const {serve} = require('micro');
const {random} = require('pokemon');

const server = http.createServer(serve(() => random()));

server.listen(4000);
----
```

The port has to be written in the call to `listen()`. If the code does not call it, name the variable `server`, or assign a `(request, response)` function to `module.exports`.

## Terminal

The `runner-command` attribute tells how to execute the example with Node. It applies to every `%interactive` listing whose title is the path of a file, including those which a web browser cannot run. The command is copied from the menu of the bar in HTML, and displayed below the code in the other formats.

```js
asciidoctor.convertFile('path/to/content.adoc', {
  attributes: {
    'runner-command': '$ cd examples\n$ node {file}'
  }
})
```

`{file}` is the title of the listing. Other attributes of the document can be used as well.

## Asciidoctor Conversion

```js
const asciidoctor = require('@asciidoctor/core')();
const runnerExtension = require('asciidoctor-extension-interactive-runner');

runnerExtension.register(asciidoctor.Extensions);

asciidoctor.convertFile('path/to/content.adoc', {
  to_file: 'path/to/content.html',
  backend: 'html5',
})
```

This creates an `interactive-runner` directory next to `content.html`. **Publish it along with the document**.

## Attributes

| Attribute | Default | Description |
| --- | --- | --- |
| `runner-assetsdir` | `interactive-runner` | Where the browser files are, relative to the HTML document. Several documents can share them (eg: `../interactive-runner`). |
| `runner-outdir` | the directory of the HTML document | Where the HTML document is saved, relative to the Asciidoc document. Only required with `asciidoctor.convert()`, which does not know about it. |
| `runner-command` | | The command which executes an example, see [Terminal](#terminal). |

## Colors

The colors follow the [`color-scheme`](https://developer.mozilla.org/docs/Web/CSS/color-scheme) of the document (light or dark), and `prefers-contrast`. A theme can change them:

```css
.interactive {
  --interactive-background: white;  /* console, menu */
  --interactive-bar: whitesmoke;
  --interactive-text: black;
  --interactive-border: dimgray;
  --interactive-accent: darkgreen;  /* button and focus */
  --interactive-accent-text: white;
  --interactive-error: darkred;
}
```

# Limitations

The extension is tested with Chromium, Firefox, and WebKit (Safari).

- The document has to be served over HTTP: browsers refuse to run the code of a page opened from the disk (`file://`).
- `events`, `path` and `util` are the only Node modules available. They lack recent additions, such as `util.parseArgs()`.
- npm packages are available as long as they do not rely on other Node modules.
- Examples are CommonJS modules: the ones which use `import` are not executed.
- The console displays `console.log()`, `info()`, `debug()`, `warn()` and `error()`.
- An example is stopped after 100 outputs.
- A site with a `Content-Security-Policy` has to allow `worker-src data:` and `script-src https://example.com data: 'unsafe-eval'`, with its own address (Safari does not recognize `'self'`).
- `Cross-Origin-Resource-Policy: same-origin` prevents the examples from running.

# Development

It requires a recent version of Node, see [`.nvmrc`](.nvmrc).

```bash
npm install
npm test                                              # conversion
npm run test:browsers                                 # execution, in Chromium
BROWSERS=chromium,firefox,webkit npm run test:browsers
```

# License

[MIT License](LICENSE).

[Cloudflare Worker]: https://developers.cloudflare.com/workers/runtime-apis/nodejs/http/
[Cloudflare playground]: https://workers.cloudflare.com/playground
