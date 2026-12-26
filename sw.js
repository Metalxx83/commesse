// Fa funzionare l'app senza rete. A ogni nuova versione cambia il numero qui sotto.
const VERSIONE = "commesse-1.0.0";
const FILE = ["./", "index.html", "stile.css", "app.js", "xlsx.js", "pdf.js", "pdf-tabelle.js", "manifest.webmanifest", "icona-180.png", "icona-192.png", "icona-512.png"];
self.addEventListener("install", e => e.waitUntil(caches.open(VERSIONE).then(c => c.addAll(FILE.map(f => new Request(f, { cache: "reload" }))))));
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n.startsWith("commesse-") && n !== VERSIONE).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener("message", e => { if (e.data === "aggiorna") self.skipWaiting(); });
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(VERSIONE).then(async c => (await c.match(e.request.mode === "navigate" ? "index.html" : e.request, { ignoreSearch: true })) || fetch(e.request)));
});
