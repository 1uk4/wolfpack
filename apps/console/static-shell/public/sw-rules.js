// Routing rules of the service worker, a plain script so sw.js can importScripts it and a test can load it. Pure functions, one global.
// Rules: /v1 and /direct are never cached or touched; the page is network-first; hashed build assets are cache-first; anything else
// same-origin is network-first. Only GET is ever handled.
(function (g) {
	function routeRequest(req, origin) {
		if (req.method !== "GET") return "bypass";
		var u = new URL(req.url);
		if (u.origin !== origin) return "bypass";
		var p = u.pathname;
		if (p === "/v1" || p.indexOf("/v1/") === 0 || p === "/direct" || p.indexOf("/direct/") === 0) return "bypass";
		if (req.mode === "navigate" || p === "/" || p === "/index.html") return "network-first";
		if (p.indexOf("/_next/static/") === 0) return "cache-first";
		return "network-first";
	}
	function isExpired(cachedAt, now, maxAgeMs) {
		return now - cachedAt > maxAgeMs;
	}
	g.wolfpackSwRules = { routeRequest: routeRequest, isExpired: isExpired };
})(typeof self !== "undefined" ? self : globalThis);
