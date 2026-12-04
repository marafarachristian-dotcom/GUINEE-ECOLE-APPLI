// sw.js — Service Worker de GUINÉE ÉCOLE (Module 15). Cache de l'application pour fonctionner sans Internet.
// Il ne touche JAMAIS aux données : elles sont dans IndexedDB, que le Service Worker n'utilise pas.
// Mise à jour : la nouvelle version attend que l'utilisateur accepte (message « ACTIVER »), pour ne rien casser en pleine saisie.
// Chemins relatifs uniquement (GitHub Pages en sous-dossier, conteneur Android).

const VERSION_CACHE = 'ge-v28-r9';
const FICHIERS = [
  "./",
  "index.html",
  "manifest.webmanifest",
  "pwa.js",
  "core/app.js",
  "core/audit.js",
  "core/db.js",
  "core/errors.js",
  "core/events.js",
  "core/ids.js",
  "core/licence-cle-publique.js",
  "core/niveaux.js",
  "core/parcours.js",
  "views/m07-saisie-simple.view.js",
  "core/licence-config.js",
  "core/platform.js",
  "core/registre.js",
  "core/ui.js",
  "modules/m01-architecture.js",
  "modules/m02-etablissements.js",
  "modules/m03-annees-classes.js",
  "modules/m04-eleves.js",
  "modules/m05-matieres-baremes.js",
  "modules/m06-evaluations-periodes.js",
  "modules/m07-saisie.js",
  "modules/m08-calcul.js",
  "modules/m09-classement.js",
  "modules/m10-bulletins.js",
  "modules/m10-pdf.js",
  "modules/m11-export-excel.js",
  "modules/m12-archives.js",
  "modules/m13-tableau-bord.js",
  "modules/m14-sauvegarde.js",
  "modules/m15-horsligne-sync.js",
  "modules/m16-licence.js",
  "modules/m17-resultats.js",
  "views/m01-architecture.view.js",
  "views/m02-etablissements.view.js",
  "views/m03-annees-classes.view.js",
  "views/m04-eleves.view.js",
  "views/m05-matieres-baremes.view.js",
  "views/m06-evaluations-periodes.view.js",
  "views/m07-saisie.view.js",
  "views/m08-calcul.view.js",
  "views/m09-classement.view.js",
  "views/m10-bulletins.view.js",
  "views/m11-export-excel.view.js",
  "views/m12-archives.view.js",
  "views/m13-tableau-bord.view.js",
  "views/m14-sauvegarde.view.js",
  "views/m16-licence.view.js",
  "views/m17-resultats.view.js",
  "css/base.css",
  "css/m09-classement.css",
  "css/m13-tableau-bord.css",
  "css/m15-horsligne-sync.css",
  "css/m16-licence.css",
  "vendor/xlsx/LICENSE",
  "vendor/xlsx/xlsx.full.min.js",
  "img/fond-logo.webp",
  "icons/favicon-64.png",
  "icons/icone-180.png",
  "icons/icone-192.png",
  "icons/icone-512-maskable.png",
  "icons/icone-512.png"
];

self.addEventListener('install', (event) => {
  self.skipWaiting(); // la nouvelle version s'active seule (les données IndexedDB ne sont pas touchées)
  event.waitUntil(
    caches.open(VERSION_CACHE).then((cache) => cache.addAll(FICHIERS.map((f) => new URL(f, self.registration.scope).href))),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((noms) => Promise.all(noms.filter((n) => n.startsWith('ge-') && n !== VERSION_CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'ACTIVER') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return; // jamais d'interception du réseau externe
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((enCache) => {
      if (enCache) return enCache;
      return fetch(req).catch(() => (req.mode === 'navigate' ? caches.match(new URL('index.html', self.registration.scope).href) : Response.error()));
    }),
  );
});
