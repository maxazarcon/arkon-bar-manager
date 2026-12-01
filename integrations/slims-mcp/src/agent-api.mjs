var ROOT = "/wp-json/abm/v1";
function legacyEvent(e) {
  if (!e || !Number.isSafeInteger(e.id)) throw new Error("Invalid agent event response");
  return { id: e.id, status: e.status, title: { raw: e.title }, content: { raw: e.description }, excerpt: { raw: e.excerpt }, link: e.link, featured_media: e.flyer?.id, abm_category: e.categories, abm_occurrences: e.occurrences, rule: e.rule, flyer_changeovers: e.flyer_changeovers, skipped: e.skipped, fingerprint: e.fingerprint, meta: { abm_event_date: e.date, abm_event_time_start: e.start_time, abm_event_time_end: e.end_time, abm_event_cost: e.cover?.mode === "none" ? "none" : e.cover?.value ?? "", abm_flyer_url: e.flyer?.url } };
}
function draftBody(body) {
  if (body.status !== void 0 && body.status !== "draft") throw new Error("Agent adapter only writes drafts");
  const out = {};
  if(body.rule!==undefined)out.rule=body.rule;
  for (const [from2, to] of [["title", "title"], ["content", "description"], ["excerpt", "excerpt"], ["featured_media", "media_id"], ["abm_category", "categories"], ["status", "status"]]) if (body[from2] !== void 0) out[to] = body[from2];
  for (const [from2, to] of [["abm_event_date", "date"], ["abm_event_time_start", "start_time"], ["abm_event_time_end", "end_time"]]) if (body.meta?.[from2] !== void 0) out[to] = body.meta[from2];
  if (body.meta?.abm_event_cost !== void 0) {
    const value = body.meta.abm_event_cost;
    out.cover = { mode: value === "none" ? "none" : value === "" ? "" : "amount", value: value === "none" ? "" : value };
  }
  return out;
}
function applied(result) {
  if (result?.outcome !== "applied" || result.details?.dry_run) throw new Error("Agent change was not applied: " + JSON.stringify({ outcome: result?.outcome, reasons: result?.reasons, change_id: result?.change_id, approve_url: result?.approve_url }));
  return result;
}
export async function agentRequest(path, options, request) {
  const url = new URL(path, "https://slimsdivebar.com");
  const method = options.method || "GET";
  if (url.pathname === "/wp-json/wp/v2/abm_category" && method === "GET") return request(ROOT + "/categories");
  const match = url.pathname.match(/^\/wp-json\/wp\/v2\/abm_event(?:\/(\d+))?$/);
  if (match) {
    const id = match[1];
    if (method === "GET") {
      if (id) return legacyEvent(await request(ROOT + "/events/" + id));
      const query = new URLSearchParams();
      for (const key of ["status", "search", "page", "per_page"]) if (url.searchParams.has(key)) query.set(key, url.searchParams.get(key));
      const data = await request(ROOT + "/events?" + query);
      if (!Array.isArray(data.events) || !Number.isInteger(data.total_pages)) throw new Error("Invalid agent event list response");
      const events = [];
      for (const e of data.events) events.push(legacyEvent(url.searchParams.get("_fields")?.includes("abm_occurrences") ? await request(ROOT + "/events/" + e.id) : e));
      Object.defineProperty(events, "totalPages", { value: Math.max(1, data.total_pages) });
      return events;
    }
    if (method === "POST") {
      const body = draftBody(options.body);
      if (id) {
        const before = await request(ROOT + "/events/" + id);
        if (before.status !== "draft") throw new Error("Refusing to modify a non-draft event");
        if (typeof before.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(before.fingerprint)) throw new Error("Agent API did not return a valid draft fingerprint");
        body.fingerprint = before.fingerprint;
      } else body.status = "draft";
      const result = applied(await request(ROOT + "/events" + (id ? "/" + id + "/update-draft" : ""), { method: "POST", body }));
      return legacyEvent(result.event);
    }
  }
  if (url.pathname === "/wp-json/wp/v2/media" && method === "POST") {
    const disposition = options.headers?.["content-disposition"] || "";
    const filename = disposition.match(/filename="([^"]+)"/)?.[1];
    if (!filename || !(options.body instanceof Uint8Array)) throw new Error("Invalid agent image upload");
    let binary = "";
    for (let i = 0; i < options.body.length; i += 8192) binary += String.fromCharCode(...options.body.slice(i, i + 8192));
    const media = applied(await request(ROOT + "/media", { method: "POST", body: { filename, base64: btoa(binary) } }));
    return { id: media.id, source_url: media.url };
  }
  throw new Error("Route unavailable in agent mode; legacy fallback is disabled");
}

