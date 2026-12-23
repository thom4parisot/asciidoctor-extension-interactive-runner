# Asciidoctor Interactive Runner [![.github/workflows/test.yml](https://github.com/thom4parisot/asciidoctor-extension-interactive-runner/actions/workflows/test.yml/badge.svg)](https://github.com/thom4parisot/asciidoctor-extension-interactive-runner/actions/workflows/test.yml)

> Transform static Asciidoc code listings into **interactive playgrounds** in web browsers. Turn them into microservices too!

Target the code listings with the `%interactive` option and you're almost done!

The code runs **in the web browser of the reader**: there is no third-party service, no account, and nothing to host but static files.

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

A bar is displayed below the code. Its button executes the code, whose console is displayed below. Values are also displayed next to the line which outputs them. Readers can change the code, and run it again.

The menu of the bar is about trying the code elsewhere: copy it, copy [the command which executes it](#terminal), or [try it with Cloudflare](#http-servers).

Listings which rely on something a web browser cannot do, such as `child_process`, do not have the button to execute them. The conversion warns about them.

## npm packages

Packages are bundled when the document is converted. Install them next to your Asciidoc document, as you would do to run the example with Node:

```bash
npm install lodash
```

## HTTP servers

The extra option `%endpoint` displays what the server responds, below the code. Requests never leave the browser.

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

If the code does not call `listen()`, name the variable `server`, or assign a `(request, response)` function to `module.exports`.

The menu also copies the code as a [Cloudflare Worker][], and opens the [Cloudflare playground][] to paste it. The npm packages are part of what is copied.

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
| `runner-node` | the version of Node converting the document | What `process.version` displays. The code is always executed by the JavaScript engine of the web browser. |

## Colors

The colors follow the [`color-scheme`](https://developer.mozilla.org/docs/Web/CSS/color-scheme) of the document (light or dark), and `prefers-contrast`. A theme can change them:

```css
.interactive {
  --interactive-background: white;  /* console, menu */
  --interactive-bar: whitesmoke;
  --interactive-text: black;
  --interactive-border: dimgray;
  --interactive-accent: darkgreen;  /* button, focus, and values within the code */
  --interactive-accent-text: white;
  --interactive-error: darkred;
}
```

# Limitations

The extension is tested with Chromium, Firefox, and WebKit (Safari).

- The document has to be served over HTTP: browsers refuse to run the code of a page opened from the disk (`file://`). The preview of `%endpoint` requires HTTPS, or `localhost`.
- These Node modules are available: `assert`, `buffer`, `events`, `fs` (files are in memory), `http`, `https`, `net` (servers only), `os`, `path`, `process`, `querystring`, `stream`, `string_decoder`, `timers`, `url`, `util` and `zlib`.
- Requests only reach the website which hosts the document, and the ones which allow it ([CORS](https://developer.mozilla.org/docs/Web/HTTP/Guides/CORS)).
- An example is stopped after 100 outputs.
- Within a preview, only relative links lead to the server.
- When the browser does not tell which line outputs a value, the value is only displayed in the console. It mostly happens with Safari.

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
