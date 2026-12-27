// Routing rules of the service worker, a plain script so sw.js can importScripts it and a test can load it. Pure functions, one global.
// Rules: /v1 and /direct are never cached or touched; the shell files (page, manifest, icons) are network-first and cached; hashed build
// assets are cache-first; a navigation to any other path goes to the network and falls back to the cached page without being stored;
// everything else passes through. Only GET is ever handled.
(function (g) {
  function routeRequest(req, origin) {
    if (req.method !== "GET") return "bypass";
    var u = new URL(req.url);
    if (u.origin !== origin) return "bypass";
    var p = u.pathname;
    if (p === "/v1" || p.indexOf("/v1/") === 0 || p === "/direct" || p.indexOf("/direct/") === 0) return "bypass";
    if (p === "/" || p === "/index.html" || p === "/manifest.webmanifest" || p.indexOf("/icons/") === 0) return "network-first";
    if (p.indexOf("/_next/static/") === 0) return "cache-first";
    if (req.mode === "navigate") return "page-fallback";
    return "bypass";
  }
  function isExpired(cachedAt, now, maxAgeMs) {
    return now - cachedAt > maxAgeMs;
  }
  g.wolfpackSwRules = { routeRequest: routeRequest, isExpired: isExpired };
})(typeof self !== "undefined" ? self : globalThis);
