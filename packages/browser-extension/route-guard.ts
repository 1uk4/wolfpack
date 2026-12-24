/**
 * The context-wide HTTP guard: every HTTP(S) request the page makes is vetted, then either served by Chromium's own
 * network stack (native SSE passthrough) or performed in Node over a connect-time-vetted lookup and fulfilled.
 */
import { isIP } from "node:net";
import { parseSetCookie, selectCookies, type FetchSite, type JarCookie } from "./cookies.js";
import { guardedFetch, HOP_BY_HOP } from "./fetcher.js";
import { hostAllowed, redactUrl } from "./policy.js";

export interface RouteGuardDeps {
  allowHosts: string[] | undefined;
  lookup: Parameters<typeof guardedFetch>[0]["lookup"];
  maxResponseBytes: number;
  timeout: () => number;
  tabOf: (req: any) => any;
  verdict: (url: string, navigation: boolean) => Promise<{ ok: boolean; reason?: string }>;
  blockOn: (tab: any, url: string, why: string | undefined) => void;
  siteFor: (tab: any, url: string, req: any, header: string | undefined, topLevel: boolean) => FetchSite;
}

export async function installRouteGuard(ctx: any, d: RouteGuardDeps): Promise<void> {
  const { allowHosts, lookup } = d;
  await ctx.route(/.*/, async (route: any) => {
      const req = route.request();
      const url: string = req.url();
      const tab = d.tabOf(req);
      try {
        const v = await d.verdict(url, req.isNavigationRequest());
        if (!v.ok) {
          d.blockOn(tab, url, v.reason);
          return await route.abort("blockedbyclient").catch(() => undefined);
        }
        if (!/^https?:/i.test(url)) return await route.continue().catch(() => undefined);
        const parsed = new URL(url);
        // SSE streams cannot pass through the Node fetcher, so two request kinds are served by Chromium's own network
        // stack (resourceType() comes from the browser). Both need the exact origin (scheme, host, port) of the tab's
        // current page, a request from the tab's main frame (no subframes, no other tabs' popups), and an allowlisted host:
        //  - EventSource: it only reads SSE-typed bodies, so any allowlisted hostname is fine.
        //  - GET fetch/xhr with Accept: text/event-stream: fetch can set headers and read any same-origin body, but
        //    the guarded fetcher already lets a same-origin page read same-origin GETs. What native adds is DNS
        //    (rebinding) and redirects, so the host must be an IP literal (no lookup at all). Redirects are not vetted:
        //    Playwright does not show the hop here. A cross-origin hop stays unreadable under fetch's default CORS
        //    mode, and a same-origin hop stays same-origin.
        // NOT covered: a named host (localhost, DNS names) doing fetch SSE still gets the refusal, and so does POST.
        // The Accept header is forgeable, which is why the rules above do not rely on it.
        // Checked once, when the request is routed: a native stream already open keeps running if the page navigates
        // away (same as EventSource always did; it stays same-origin to the old page). A fetch fired by the old document
        // during a navigation is judged against the new page and refused: that race fails closed.
        const rt: string = req.resourceType();
        const sameOriginMain = !!tab && tab.pageOrigin() === parsed.origin && tab.isMainFrame(req.frame());
        const sseFetch =
          (rt === "fetch" || rt === "xhr") &&
          req.method().toUpperCase() === "GET" &&
          /text\/event-stream/i.test(req.headers().accept ?? "") &&
          isIP(parsed.hostname.replace(/^\[|\]$/g, "")) !== 0;
        if ((rt === "eventsource" || sseFetch) && sameOriginMain && hostAllowed(parsed.hostname, allowHosts)) {
          return await route.continue().catch(() => undefined);
        }
        const method: string = req.method();
        const rawHeaders = (await req.allHeaders()) as Record<string, string>;
        const headers: Record<string, string> = {};
        for (const [k, val] of Object.entries(rawHeaders)) {
          const lk = k.toLowerCase();
          if (!HOP_BY_HOP.includes(lk) && lk !== "accept-encoding" && lk !== "cookie") headers[k] = val;
        }
        headers["accept-encoding"] = "identity";
        const body: Buffer | null = req.postDataBuffer();
        if (!["GET", "HEAD"].includes(method.toUpperCase()) && !body && /multipart|octet-stream/i.test(rawHeaders["content-type"] ?? "")) {
          d.blockOn(tab, url, "unsupported request body (file/blob upload cannot be read); aborted instead of sending it empty");
          return await route.abort("failed").catch(() => undefined);
        }
        const topLevel = req.isNavigationRequest() && !req.frame().parentFrame();
        const site = d.siteFor(tab, url, req, rawHeaders["sec-fetch-site"], topLevel);
        const jar = (await ctx.cookies(url)) as JarCookie[];
        const cookies = selectCookies(jar, { requestUrl: url, site, method, topLevelNavigation: topLevel });
        if (cookies.length) headers["cookie"] = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
        const res = await guardedFetch({
          url,
          method,
          headers,
          body,
          lookup,
          maxBytes: d.maxResponseBytes,
          timeoutMs: d.timeout(),
        });
        const loc = res.headers["location"];
        if (res.status >= 300 && res.status < 400 && typeof loc === "string") {
          const target = new URL(loc, url).toString();
          const rv = await d.verdict(target, req.isNavigationRequest());
          if (!rv.ok) {
            d.blockOn(tab, url, `redirect to ${redactUrl(target)}: ${rv.reason}`);
            return await route.abort("blockedbyclient").catch(() => undefined);
          }
        }
        const setCookies = res.headers["set-cookie"];
        if (setCookies) await storeCookies(ctx, url, Array.isArray(setCookies) ? setCookies : [setCookies]);
        const out: Record<string, string> = {};
        for (const [k, val] of Object.entries(res.headers)) {
          if (
            [
              "set-cookie",
              "content-encoding",
              "connection",
              "keep-alive",
              "te",
              "trailer",
              "upgrade",
              "proxy-connection",
              "transfer-encoding",
              "content-length",
            ].includes(k)
          )
            continue;
          out[k] = Array.isArray(val) ? val.join(", ") : String(val);
        }
        return await route.fulfill({ status: res.status, headers: out, body: res.body }).catch(() => undefined);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.startsWith("blocked:")) d.blockOn(tab, url, msg.slice(8).trim());
        else d.blockOn(tab, url, `request failed: ${msg}`);
        return route.abort(msg.startsWith("blocked:") ? "blockedbyclient" : "failed").catch(() => undefined);
      }
  });
}

/** Validate each Set-Cookie (see cookies.ts) and store the survivors in the context's jar. */
async function storeCookies(ctx: any, url: string, headers: string[]) {
  const host = new URL(url).hostname;
  for (const h of headers) {
    const c = parseSetCookie(h, url);
    if (!c) continue;
    const cookie: Record<string, unknown> = {
      name: c.name,
      value: c.value,
      domain: c.domain ?? host,
      path: c.path,
      secure: c.secure,
      httpOnly: c.httpOnly,
      ...(c.sameSite ? { sameSite: c.sameSite } : {}),
      ...(c.expires !== undefined ? { expires: c.expires } : {}),
    };
    await ctx.addCookies([cookie]).catch(() => undefined);
  }
}
