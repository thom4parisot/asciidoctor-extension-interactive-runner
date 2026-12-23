import { run } from './runtime.mjs';

const load = async (url) => {
  const response = await fetch(url);
  return response.ok ? response.text() : '';
};

const respond = async ({ port, url, method, headers, body }) => {
  const { handle } = await import('./http.mjs');
  const response = await handle(port, new Request(`http://localhost:${port}${url}`, { method, headers, body }));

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

  await run({ ...data, packages: data.packages && await load(data.packages) });
  postMessage({ type: 'done' });
});
