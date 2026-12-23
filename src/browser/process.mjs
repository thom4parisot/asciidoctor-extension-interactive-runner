import process from '@jspm/core/nodelibs/process';
import EventEmitter from '@jspm/core/nodelibs/events';

const emitter = new EventEmitter();

for (const name of ['on', 'once', 'off', 'addListener', 'removeListener', 'removeAllListeners', 'emit', 'listeners', 'listenerCount']) {
  process[name] = (...args) => {
    const result = emitter[name](...args);
    return result === emitter ? process : result;
  };
}

/**
 * Enough of a Writable for `process.stdout.write()` and `stream.pipe(process.stdout)`.
 *
 * @param {(text: string) => void} write
 * @returns {EventEmitter}
 */
export const createOutput = (write) => {
  const decoder = new TextDecoder();

  return Object.assign(new EventEmitter(), {
    columns: 80,
    isTTY: false,
    writable: true,
    write (chunk, encoding, callback = encoding) {
      write(typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true }));

      if (typeof callback === 'function') {
        queueMicrotask(callback);
      }

      return true;
    },
    end (chunk) {
      return chunk === undefined || this.write(chunk);
    }
  });
};

export default process;
