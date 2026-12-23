import EventEmitter from '@jspm/core/nodelibs/events';
import { toFetchResponse, toReqRes } from 'fetch-to-node';

/** @type {Map<number, EventEmitter>} */
const servers = new Map();
let nextPort = 49152;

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
 * @param {Request} request
 * @returns {Promise<Response>}
 */
export const handle = async (port, request) => {
  const server = servers.get(port);

  if (!server) {
    return new Response(`Nothing listens on port ${port}.`, { status: 502 });
  }

  const { req, res } = toReqRes(request);
  server.emit('request', req, res);

  return toFetchResponse(res);
};
