// This is a classic worker, as `importScripts()` does not exist in the others: no static import here.

const load = async (url) => {
  const response = await fetch(url);
  return response.ok ? response.text() : '';
};

const respond = async ({ port, url, ...options }) => {
  const { handle } = await import('./http.mjs');
  const response = await handle(port, url, options);

  return {
    status: response.status,
    statusText: response.statusText,
    headers: [...response.headers],
    body: await response.arrayBuffer(),
  };
};

addEventListener('message', async ({ data, ports: [reply] }) => {
  if (data.type === 'request') {
    return reply.postMessage(await respond(data));
  }

  const [{ run }, packages] = await Promise.all([
    import('./runtime.mjs'),
    data.packages && load(data.packages)
  ]);

  await run({ ...data, packages });
  postMessage({ type: 'done' });
});
