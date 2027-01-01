// Service worker of the static console: caches the shell so it loads offline (13-console.md §4). It never touches /v1 or /direct
// (see sw-rules.js). Cache size and lifetime come from the registration URL (?maxEntries=&maxAgeDays=), editable in the runtime config.
importScripts("/sw-rules.js");

var rules = self.wolfpackSwRules;
var CACHE = "wolfpack-shell-v2";
var params = new URL(self.location.href).searchParams;
var MAX_ENTRIES = Number(params.get("maxEntries")) || 100;
var MAX_AGE_MS = (Number(params.get("maxAgeDays")) || 30) * 86400000;
var STAMP = "x-sw-cached-at";
// The same names as in src/shared/push/push-shown.ts.
var PUSH_CACHE = "wolfpack-push";
var SHOWN = "/__push/shown";
var SHOWN_LOCK = "wolfpack.push.shown";
var MAX_SHOWN = 50;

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
              return n !== CACHE && n !== PUSH_CACHE;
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

// Every push must show a notification: Safari revokes the permission after silent ones.
function readPush(data) {
  var p = null;
  try {
    p = data.json();
  } catch (e) {
    p = null;
  }
  var ok = p && typeof p.title === "string" && typeof p.body === "string" && typeof p.tag === "string";
  return ok ? p : { title: "Wolfpack", body: "A wolf is waiting for an answer", tag: "" };
}

// Pushes arrive side by side and the page edits the record too: one read and write at a time.
var recording = Promise.resolve();

function remember(note) {
  var run = function () {
    var locks = self.navigator && self.navigator.locks;
    return locks
      ? locks.request(SHOWN_LOCK, function () {
          return record(note);
        })
      : record(note);
  };
  recording = recording.then(run, run);
  return recording;
}

function record(note) {
  return caches.open(PUSH_CACHE).then(function (cache) {
    return cache
      .match(SHOWN)
      .then(function (hit) {
        return hit ? hit.json() : [];
      })
      .then(function (list) {
        var next = list.filter(function (s) {
          return s.tag !== note.tag;
        });
        next.push({ tag: note.tag, body: note.body });
        return cache.put(SHOWN, new Response(JSON.stringify(next.slice(-MAX_SHOWN))));
      });
  });
}

// iOS ignores `tag`, so an older notification of the same item is closed by hand.
function closeOlder(tag) {
  if (!tag) return Promise.resolve();
  return self.registration
    .getNotifications()
    .then(function (list) {
      list.forEach(function (n) {
        var key = n.data && n.data.key;
        if ((key === undefined || key === null ? n.tag : key) === tag) n.close();
      });
    })
    .catch(function () {});
}

self.addEventListener("push", function (event) {
  var note = readPush(event.data);
  event.waitUntil(
    closeOlder(note.tag)
      .then(function () {
        var options = { body: note.body, icon: "/icons/icon-192.png", data: { key: note.tag } };
        if (note.tag) options.tag = note.tag;
        return self.registration.showNotification(note.title, options);
      })
      .then(function () {
        return note.tag ? remember(note).catch(function () {}) : undefined;
      }),
  );
});

self.addEventListener("notificationclick", function (event) {
  var key = (event.notification.data && event.notification.data.key) || "";
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (list) {
      var win =
        list.filter(function (c) {
          return c.focused;
        })[0] || list[0];
      if (!win) return self.clients.openWindow(key ? "/#/?need=" + encodeURIComponent(key) : "/");
      return win
        .focus()
        .catch(function () {})
        .then(function () {
          if (key) win.postMessage({ type: "wolfpack.open-need", key: key });
        });
    }),
  );
});

// The worker holds no hub token: it renews the browser's subscription, and the app sends it to the hub at its next start.
self.addEventListener("pushsubscriptionchange", function (event) {
  var old = event.oldSubscription;
  if (event.newSubscription || !old) return;
  event.waitUntil(self.registration.pushManager.subscribe(old.options).catch(function () {}));
});
