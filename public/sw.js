/* Service worker do Anotador - guarda apenas a interface (HTML, CSS, JS, ícones).
 * Anotações, API e anexos NUNCA passam pelo cache. */
const CACHE = 'anotador-shell-v1';
const SHELL = ['/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/favicon.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;

  // 1) Só GET. POST/PUT/DELETE (salvar, excluir, login) passam direto.
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // 2) Outros domínios (API Gateway da AWS, S3, Google Fonts) passam direto, sem cache.
  if (url.origin !== self.location.origin) return;

  // 3) Página: rede primeiro; cópia guardada só se estiver sem internet.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put('/', copy));
          return res;
        })
        .catch(() => caches.match('/'))
    );
    return;
  }

  // 4) Arquivos da interface gerados pelo Vite (/assets/...) e ícones: cache primeiro.
  //    O Vite muda o nome do arquivo a cada build, então nunca fica desatualizado.
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        });
      })
    );
  }
  // Qualquer outra coisa: comportamento normal do navegador.
});
