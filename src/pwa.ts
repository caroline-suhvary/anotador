// Registra o service worker do Anotador (só no site publicado, nunca no npm run dev).
const isLocal = ['localhost', '127.0.0.1'].includes(window.location.hostname);
if ('serviceWorker' in navigator && !isLocal) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.warn('Service worker não registrado:', err);
    });
  });
}

export {};
