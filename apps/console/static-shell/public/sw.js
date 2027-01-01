// Service worker of the static console: caches the shell so it loads offline (13-console.md §4). It never touches /v1 or /direct
// (see sw-rules.js). Cache size and lifetime come from the registration URL (?maxEntries=&maxAgeDays=), editable in the runtime config.
importScripts("/sw-rules.js");

var rules = self.wolfpackSwRules;
var CACHE = "wolfpack-shell-v2";
var params = new URL(self.location.href).searchParams;
var MAX_ENTRIES = Number(params.get("maxEntries")) || 100;
var MAX_AGE_MS = (Number(params.get("maxAgeDays")) || 30) * 86400000;
var STAMP = "x-sw-cached-at";

function stamped(res) {
  var headers = new Headers(res.headers);
  headers.set(STAMP, String(Date.now()));
  return res
    .clone()
    .blob()
    .then(function (body) {
      return new Response(body, { status: res.status, statusText: res.statusText, headers: headers });
    });
}

function trim(cache) {
  return cache.keys().then(function (keys) {
    var extra = keys.length - MAX_ENTRIES;
    return Promise.all(
      keys.slice(0, Math.max(0, extra)).map(function (k) {
        return cache.delete(k);
      }),
    );
  });
}

function store(req, res) {
  if (!res || !res.ok || res.type !== "basic" || res.headers.get("cache-control") === "no-store") return Promise.resolve();
  return caches.open(CACHE).then(function (cache) {
    return stamped(res)
      .then(function (copy) {
        return cache.put(req, copy);
      })
      .then(function () {
        return trim(cache);
      });
  });
}

function networkFirst(req, isPage) {
  return fetch(req).then(
    function (res) {
      store(req, res.clone());
      return res;
    },
    function () {
      return caches.match(req).then(function (hit) {
        if (hit) return hit;
        return isPage
          ? caches.match("/").then(function (r) {
              return r || Response.error();
            })
          : Response.error();
      });
    },
  );
}

// A navigation to an app path (the SPA routes client-side): network, then the cached page. Never stored.
function pageFallback(req) {
  return fetch(req).catch(function () {
    return caches.match("/").then(function (r) {
      return r || Response.error();
    });
  });
}

function cacheFirst(req) {
  return caches.match(req).then(function (hit) {
    if (hit && !rules.isExpired(Number(hit.headers.get(STAMP)) || 0, Date.now(), MAX_AGE_MS)) return hit;
    return fetch(req).then(
      function (res) {
        store(req, res.clone());
        return res;
      },
      function () {
        return hit || Response.error();
      },
    );
  });
}

// Install: fetch the page and every build asset it names, so the first offline start works without a second visit.
self.addEventListener("install", function (event) {
  event.waitUntil(
    fetch("/", { cache: "reload" })
      .then(function (res) {
        return res
          .clone()
          .text()
          .then(function (html) {
            var urls = ["/manifest.webmanifest", "/icons/icon-192.png"];
            var seen = {};
            (html.match(/\/_next\/static\/[^"'\\) ]+/g) || []).forEach(function (u) {
              if (!seen[u]) {
                seen[u] = 1;
                urls.push(u);
              }
            });
            return store(new Request("/"), res).then(function () {
              return Promise.all(
                urls.map(function (u) {
                  return fetch(u)
                    .then(function (r) {
                      return store(new Request(u), r);
                    })
                    .catch(function () {});
                }),
              );
            });
          });
      })
      .catch(function () {})
      .then(function () {
        return self.skipWaiting();
      }),
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches
      .keys()
      .then(function (names) {
        return Promise.all(
          names
            .filter(function (n) {
              return n !== CACHE;
            })
            .map(function (n) {
              return caches.delete(n);
            }),
        );
      })
      .then(function () {
        return self.clients.claim();
      }),
  );
});

self.addEventListener("fetch", function (event) {
  var req = event.request;
  var how = rules.routeRequest({ method: req.method, url: req.url, mode: req.mode }, self.location.origin);
  if (how === "bypass") return;
  event.respondWith(how === "cache-first" ? cacheFirst(req) : how === "page-fallback" ? pageFallback(req) : networkFirst(req, req.mode === "navigate"));
});
