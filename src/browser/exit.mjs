/**
 * Node exits when nothing remains to be done. We count what keeps it alive in order to tell when it happens.
 *
 * It has to be called before any other module, as they rely on these functions too.
 *
 * @returns {(callback: () => void) => void} Calls back once everything is over
 */
export const trackActivity = () => {
  const { clearInterval, clearTimeout, fetch, setInterval, setTimeout } = globalThis;
  const timers = new Set();
  let requests = 0;
  let onIdle = null;

  const check = () => setTimeout(() => {
    if (onIdle && timers.size === 0 && requests === 0) {
      const callback = onIdle;
      onIdle = null;
      callback();
    }
  });

  const clear = (id) => {
    clearTimeout(id);
    timers.delete(id);
    check();
  };

  Object.assign(globalThis, {
    setTimeout (callback, delay, ...args) {
      const id = setTimeout(() => {
        timers.delete(id);
        check();
        callback(...args);
      }, delay);

      timers.add(id);
      return id;
    },
    setInterval (callback, delay, ...args) {
      const id = setInterval(callback, delay, ...args);
      timers.add(id);
      return id;
    },
    setImmediate: (callback, ...args) => globalThis.setTimeout(callback, 0, ...args),
    clearImmediate: clear,
    clearInterval: clear,
    clearTimeout: clear,
    async fetch (...args) {
      requests++;

      try {
        return await fetch(...args);
      }
      finally {
        requests--;
        check();
      }
    },
  });

  return (callback) => {
    onIdle = callback;
    check();
  };
};
