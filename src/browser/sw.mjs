// Hands over the requests of the previews to the page which runs the server.
// It only controls the pages below `preview/`, never the document itself.

const { scope } = registration;
const NULL_BODY = [204, 205, 304];

/** @param {Request} request */
const relay = async (request, id, url) => {
  const windows = await clients.matchAll({ includeUncontrolled: true, type: 'window' });
  const body = ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer();

  // Several tabs can display the same document: only the one which owns the preview answers
  const response = await new Promise(resolve => {
    for (const page of windows.filter(({ url }) => !url.startsWith(scope))) {
      const { port1, port2 } = new MessageChannel();

      port1.onmessage = ({ data }) => resolve(data);
      page.postMessage({ id, url, method: request.method, headers: [...request.headers], body }, [port2]);
    }
  });

  return new Response(NULL_BODY.includes(response.status) ? null : response.body, response);
};

addEventListener('install', () => skipWaiting());

addEventListener('fetch', event => {
  const { request } = event;
  const { href, origin, pathname, search } = new URL(request.url);

  if (origin !== location.origin) {
    return;
  }

  event.respondWith((async () => {
    // Pages often ask for absolute URLs, such as `/main.css`
    const isInScope = href.startsWith(scope);
    const page = isInScope ? href : (await clients.get(event.clientId))?.url ?? '';
    const [id] = page.replace(scope, '').split('/');
    const path = isInScope ? pathname.replace(`${new URL(scope).pathname}${id}`, '') : pathname;

    return relay(request, id, `${path || '/'}${search}`);
  })());
});
