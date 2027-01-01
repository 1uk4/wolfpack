// A pack started by `wolfpack up` has wolfd only: the hub's routes do not exist there. This answers them 404 without a request, so nothing polls them.
const HUB_ONLY = /^\/v1\/(pack\/health|presence|needs-you|machines|prefs|models|updates|activity|events|push)(\/|\?|$)/;

/** `fetch` that never sends a hub-only route to wolfd; every other request goes through unchanged. */
export function localFetch(next: typeof fetch): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), "http://local");
    if (HUB_ONLY.test(url.pathname + url.search)) {
      return new Response(
        JSON.stringify({
          error: { code: "not_found", message: `no route ${url.pathname}` },
        }),
        {
          status: 404,
          headers: { "content-type": "application/json" },
        },
      );
    }
    return next(input, init);
  };
}
