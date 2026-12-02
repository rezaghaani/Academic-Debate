// Network first for the app's own files, so updates arrive; cached copy when offline.
const CACHE = "academic-debate-v17";
const SHELL = ["./", "index.html", "styles.css", "app.js", "editor.js", "evidence.js", "profiles.js", "templates.js", "learn.js", "usage.js", "skills.js", "sync.js", "refs.js", "identity.js", "track.js", "factcheck.js", "watch.js", "tables.js", "gaps.js", "review.js", "figures.js", "voice.js", "setup.js", "discover.js", "manifest.webmanifest", "icon.svg"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then((r) => { const c = r.clone(); caches.open(CACHE).then((x) => x.put(e.request, c)); return r; })
    .catch(() => caches.match(e.request)));
});
