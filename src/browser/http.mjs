import EventEmitter from '@jspm/core/nodelibs/events';
import { toFetchResponse, toReqRes } from 'fetch-to-node';

/** @type {Map<number, EventEmitter>} */
const servers = new Map();
let nextPort = 49152;

export const isServing = () => servers.size > 0;

const { fetch } = globalThis;

/** `http.request()` reads the body of every response, but Firefox and Safari do not give any to `HEAD` */
globalThis.fetch = async (...args) => {
  const response = await fetch(...args);

  return response.body ? response : Object.defineProperty(response, 'body', { value: new Blob([]).stream() });
};

/**
 * `http.createServer()` without a network: requests are handed over by `handle()`.
 *
 * @param {(port: number) => void} onListening
 */
export const createHttp = (onListening) => {
  function Server (options, listener = options) {
    const server = new EventEmitter();
    let port = null;

    if (typeof listener === 'function') {
      server.on('request', listener);
    }

    return Object.assign(server, {
      listen (...args) {
        const [first] = args;
        const callback = args.find(arg => typeof arg === 'function');

        port = Number(first?.port ?? first) || nextPort++;

        if (callback) {
          server.once('listening', callback);
        }

        queueMicrotask(() => {
          if (servers.has(port)) {
            const error = new Error(`listen EADDRINUSE: address already in use :::${port}`);
            return server.emit('error', Object.assign(error, { code: 'EADDRINUSE', port }));
          }

          servers.set(port, server);
          server.listening = true;
          server.emit('listening');
          onListening(port);
        });

        return server;
      },
      address: () => server.listening ? { address: '::', family: 'IPv6', port } : null,
      close (callback) {
        servers.delete(port);
        server.listening = false;
        queueMicrotask(() => {
          server.emit('close');
          callback?.();
        });

        return server;
      },
      listening: false,
      ref: () => server,
      unref: () => server,
      setTimeout: () => server,
    });
  }

  return { Server, createServer: (...args) => new Server(...args) };
};

/**
 * @param {number} port
 * @param {string} url
 * @param {{ method: string, headers: [string, string][], body?: ArrayBuffer }} options
 * @returns {Promise<Response>}
 */
export const handle = async (port, url, options) => {
  const server = servers.get(port);

  if (!server) {
    return new Response(`Nothing listens on port ${port}.`, { status: 502 });
  }

  const request = new Request(`http://localhost:${port}${url}`, options);

  // fetch-to-node reads the body as a stream, which Firefox only provides with responses
  if (options.body && !request.body) {
    Object.defineProperty(request, 'body', { value: new Response(options.body).body });
  }

  const { req, res } = toReqRes(request);
  server.emit('request', req, res);

  return toFetchResponse(res);
};
