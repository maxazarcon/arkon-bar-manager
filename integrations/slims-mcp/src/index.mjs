import {agentRequest} from './agent-api.mjs';
var SITE = "https://slimsdivebar.com";
var JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" };
var TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
var writable = (fields2) => ({ type: "object", properties: fields2, required: Object.keys(fields2).filter((k) => fields2[k].required).map((k) => k) });
var s = (description, required = false) => ({ type: "string", description, ...required ? { required: true } : {} });
var n = (description) => ({ type: "integer", description });
var fields = {
  title: s("Event title", true),
  date: s("Local event date YYYY-MM-DD", true),
  start_time: s("Local time HH:mm (24h), e.g. 13:00", true),
  end_time: s("Local HH:mm end, rolls into following day when earlier than start; or close", true),
  description: s("Optional description in plain text or safe HTML"),
  excerpt: s("Short description for calendar listings"),
  cover: s("Cover charge: number as text, none for no cover, omit if unknown"),
  category_ids: { type: "array", items: { type: "integer" }, description: "Existing abm_category term IDs" },
  media_id: n("WordPress Media Library attachment ID for featured image"),
recurrence:{type:'object',description:'Optional recurrence for a draft: one event with generated dates. Omit to preserve current rule; type empty clears a draft rule. Agent mode only.',additionalProperties:false,required:['type'],properties:{type:{type:'string',enum:['','daily','weekly','monthly_date','monthly_day']},interval:{type:'integer',minimum:1,maximum:52},weekdays:{type:'array',items:{type:'integer',minimum:0,maximum:6},description:'Weekly days: Sunday=0, Monday=1 through Saturday=6'},until:s('Optional final date YYYY-MM-DD; empty for no end date'),count:{type:'integer',minimum:0,maximum:1000,description:'0 for no count limit'},exceptions:{type:'array',items:{type:'string'},description:'Skipped dates YYYY-MM-DD'}}}
};
var existingFields = Object.fromEntries(["title", "description", "start_time", "end_time", "cover", "media_id"].map((k) => [k, { ...fields[k], required: false }]));
const calendarFields = {
  id: n("Published one-off event post ID"),
  fingerprint: s("Exact fingerprint from get_event"),
  dry_run: { type: "boolean", description: "Classify only; write nothing and queue no approval" }
};
var TOOL_SPEC = [
  { name: "connection_status", description: "Check if the WordPress connection is configured and accessible.", inputSchema: writable({}), annotations: { readOnlyHint: true } },
  { name: "list_events", description: "Find existing Slim's events, including drafts, before creating duplicates.", inputSchema: writable({ search: s("Optional text search"), status: { type: "string", enum: ["publish", "draft", "pending", "future", "private"], description: "Default publish" }, per_page: n("Maximum 1-100, default 30") }), annotations: { readOnlyHint: true } },
  { name: "get_event", description: "Read an existing event, including metadata and locked occurrence information.", inputSchema: writable({ id: { ...n("Event post ID"), required: true } }), annotations: { readOnlyHint: true } },
  { name: "get_media", description: "Read an existing image attachment by ID to reuse uploaded flyers. Agent mode only. Does not upload or change files.", inputSchema: writable({ id: n("Media Library image attachment ID") }), annotations: { readOnlyHint: true } },
  { name: "update_existing_event", description: "Edit details, times or an existing flyer on a saved event, including published events. Requires its current fingerprint from get_event. Preserves dates, recurrence and status. Time edits affect the series; classifier may hold for owner review. Never bypasses approval. Agent mode only.", inputSchema: writable({ id: n("Existing event ID"), fingerprint: s("Exact fingerprint from get_event"), ...existingFields, dry_run: { type: "boolean", description: "Classify only; write nothing" } }) },
  { name: "reschedule_event", description: "Move an upcoming published one-off on Slim's calendar while preserving its post ID and artwork. Optional times; requires current fingerprint. Preview with dry_run. Agent mode only; keeps WordPress duplicate and approval checks.", inputSchema: writable({ ...calendarFields, date: s("New local date YYYY-MM-DD"), start_time: fields.start_time, end_time: fields.end_time }) },
  { name: "unpublish_event", description: "Return one upcoming, unlocked, published event to draft in an authorized calendar batch. Use the current get_event fingerprint and preview with dry_run. Preserves the post and flyer. Sites with delegated cancellations apply it directly. An approval_required response leaves it live. Agent mode only.", inputSchema: writable(calendarFields), annotations: { destructiveHint: true } },
  { name: "set_series_flyer_from", description: "Set a flyer on a published recurring series starting at an exact future occurrence, without changing the earlier artwork, dates or titles. Agent mode only. Use dry_run first. Pass media_id 0 to clear a changeover.", inputSchema: writable({ ...calendarFields, from_date: s("First affected local occurrence date YYYY-MM-DD"), media_id: n("Existing image attachment ID, or 0 to clear") }) },
  { name: "list_categories", description: "Find available event category IDs.", inputSchema: writable({}), annotations: { readOnlyHint: true } },
  { name: "create_event_draft", description: "Create a genuine unpublished WordPress event with proper date, time, metadata, optional recurrence rule and flyer. One recurring event generates its dates; never publishes.", inputSchema: writable(fields) },
  { name: "update_event_draft", description: "Update an existing draft, including its recurrence rule. Omitted recurrence preserves existing dates. Does not publish or edit live events.", inputSchema: writable({ id: { ...n("Draft post ID"), required: true }, ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, { ...v, ...(Array.isArray(v.required)?{}:{required:false}) }])) }) },
  { name: "upload_flyer", description: "Upload an image to WordPress Media Library from a base64-encoded jpeg, png or webp, optionally attach it to a draft event.", inputSchema: writable({ filename: s("Image filename ending .jpg, .jpeg, .png or .webp", true), mime_type: { type: "string", enum: ["image/jpeg", "image/png", "image/webp"], description: "Image MIME type", required: true }, base64_data: s("Raw base64-encoded image, maximum 5 MiB decoded", true), event_id: n("Optional draft event ID to set as its featured media") }) },
  { name: "preview_event", description: "Get the real WordPress draft edit/preview URLs and current event metadata. Includes the private WordPress-rendered preview when available.", inputSchema: writable({ id: { ...n("Draft post ID"), required: true } }), annotations: { readOnlyHint: true } },
  { name: "publish_event", description: "Publish a reviewed draft when the user authorizes publication, including a clearly identified batch. The caller supplies confirmation PUBLISH <id>; the user need not type that literal phrase. Agent mode uses existing OAuth authorization and an atomic saved-draft fingerprint check, without a second owner web login.", inputSchema: writable({ id: { ...n("Draft post ID"), required: true }, confirmation: s("Must exactly equal PUBLISH followed by a space and this post ID", true) }) }
];
for (const t of TOOL_SPEC) {
  for (const k of Object.keys(t.inputSchema.properties)) {
    if(typeof t.inputSchema.properties[k].required==='boolean')delete t.inputSchema.properties[k].required;
  }
  t.inputSchema.required = t.name === "create_event_draft" ? ["title", "date", "start_time", "end_time"] : t.name === "set_series_flyer_from" ? ["id", "fingerprint", "from_date", "media_id"] : t.name === "reschedule_event" ? ["id", "fingerprint", "date"] : ["update_existing_event", "unpublish_event"].includes(t.name) ? ["id", "fingerprint"] : t.name === "get_media" || t.name === "update_event_draft" || t.name === "get_event" || t.name === "preview_event" ? ["id"] : t.name === "upload_flyer" ? ["filename", "mime_type", "base64_data"] : t.name === "publish_event" ? ["id", "confirmation"] : [];
  t.inputSchema.additionalProperties = false;
}
var reply = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), { status, headers: { ...JSON_HEADERS, ...extra } });
function error(code, message) {
  return { code, message };
}
function fail(message) {
  throw new Error(message);
}
async function authorized(req, env2) {
  const secret = env2.MCP_API_KEY;
  if (!secret || secret.length < 24) return false;
  const supplied = req.headers.get("authorization") || "";
  if (!supplied.startsWith("Bearer ")) return false;
  const x = new TextEncoder().encode(supplied.slice(7)), y = new TextEncoder().encode(secret);
  if (x.byteLength !== y.byteLength) return false;
  return crypto.subtle.timingSafeEqual(x, y);
}
function validDate(date) {
  if (typeof date !== "string" || !DATE_RE.test(date)) return false;
  const d = /* @__PURE__ */ new Date(date + "T12:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === date;
}
function validTime(time) {
  return typeof time === "string" && (TIME_RE.test(time) || time === "close");
}
function integer(value) {
  return Number.isSafeInteger(value) && value > 0;
}
function wpCredentials(env2) {
  return env2.WP_API_MODE === "agent-v1" ? [env2.WP_AGENT_USERNAME, env2.WP_AGENT_APP_PASSWORD] : [env2.WP_USERNAME, env2.WP_APP_PASSWORD];
}
function base64Auth(env2) {
  const [username, password] = wpCredentials(env2);
  if (!username || !password) fail(env2.WP_API_MODE === "agent-v1" ? "Dedicated WordPress agent credentials are not configured; legacy fallback is disabled" : "WordPress connection is not configured. Set WP_USERNAME and WP_APP_PASSWORD as Worker secrets.");
  return "Basic " + btoa(unescape(encodeURIComponent(username + ":" + password)));
}
async function wp(env2, path, options = {}) {
  if (env2.WP_API_MODE === "agent-v1") return agentRequest(path, options, (route, opts = {}) => wpRaw(env2, route, opts));
  return wpRaw(env2, path, options);
}
async function wpRaw(env2, path, options = {}) {
  if (!path.startsWith("/wp-json/")) fail("Invalid WordPress API path");
  const url = new URL(path, SITE);
  const controller = new AbortController();
  const timer2 = setTimeout(() => controller.abort(), 14e3);
  try {
    const res = await fetch(url, { method: options.method || "GET", headers: { "Authorization": base64Auth(env2), "Accept": "application/json", ...options.headers || {}, ...options.body && !(options.body instanceof Uint8Array) ? { "Content-Type": "application/json" } : {} }, body: options.body instanceof Uint8Array ? options.body : options.body ? JSON.stringify(options.body) : void 0, signal: controller.signal, redirect: "manual" });
    if (res.status >= 300 && res.status < 400) fail("WordPress API refused redirect");
    const contentType = res.headers.get("content-type") || "";
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      fail("WordPress returned non-JSON response (" + res.status + ").");
    }
    if (options.classified && res.status === 409 && data?.outcome === "refused") return data;
    if (!res.ok) fail("WordPress API " + res.status + ": " + String(data?.code || "request_failed").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80));
    if (Array.isArray(data)) Object.defineProperty(data, "totalPages", { value: Number(res.headers.get("x-wp-totalpages") || 1) });
    return data;
  } catch (e) {
    if (e.name === "AbortError") fail("WordPress API timed out");
    throw e;
  } finally {
    clearTimeout(timer2);
  }
}
function assertFields(a, allowed) {
  if (!a || typeof a !== "object" || Array.isArray(a)) fail("Arguments must be an object");
  for (const key of Object.keys(a)) {
    if (!allowed.includes(key)) fail("Unsupported input field: " + key);
  }
}
function normalizeRecurrence(r){
 assertFields(r,['type','interval','weekdays','until','count','exceptions']);
 if(!['','daily','weekly','monthly_date','monthly_day'].includes(r.type))fail('Invalid recurrence type');
 if(r.interval!==undefined&&(!Number.isInteger(r.interval)||r.interval<1||r.interval>52))fail('Invalid recurrence interval');
 if(r.count!==undefined&&(!Number.isInteger(r.count)||r.count<0||r.count>1000))fail('Invalid recurrence count');
 if(r.until!==undefined&&r.until!==''&&!validDate(r.until))fail('Invalid recurrence until');
 if(r.weekdays!==undefined&&(!Array.isArray(r.weekdays)||r.weekdays.length>7||!r.weekdays.every(d=>Number.isInteger(d)&&d>=0&&d<=6)))fail('Invalid recurrence weekdays');
 if(r.type==='weekly'&&!r.weekdays?.length)fail('Weekly recurrence requires weekdays');
 if(r.exceptions!==undefined&&(!Array.isArray(r.exceptions)||r.exceptions.length>1000||!r.exceptions.every(validDate)))fail('Invalid recurrence exceptions');
 return {...r};
}
function normalizeEvent(a, creating) {
  const keys = Object.keys(fields);
  assertFields(a, creating ? keys : ["id", ...keys]);
  if (creating && (!a.title || !a.date || !a.start_time || !a.end_time)) fail("Title, date, start_time and end_time are required");
  if (a.title !== void 0 && (typeof a.title !== "string" || !a.title.trim() || a.title.length > 200)) fail("Invalid title");
  if (a.date !== void 0 && !validDate(a.date)) fail("Invalid date, use YYYY-MM-DD");
  if (a.start_time !== void 0 && (!validTime(a.start_time) || a.start_time === "close")) fail("Invalid start time");
  if (a.end_time !== void 0 && !validTime(a.end_time)) fail("Invalid end time");
  for (const k of ["description", "excerpt", "cover"]) if (a[k] !== void 0 && (typeof a[k] !== "string" || a[k].length > 2e4)) fail("Invalid " + k);
  if (a.category_ids !== void 0 && (!Array.isArray(a.category_ids) || a.category_ids.length > 20 || !a.category_ids.every(integer))) fail("Invalid categories");
  if (a.media_id !== void 0 && !integer(a.media_id)) fail("Invalid media attachment ID");
  const out = {};
  if(a.recurrence!==undefined){out.rule=normalizeRecurrence(a.recurrence);if(a.date&&a.recurrence.until&&a.recurrence.until<a.date)fail('Recurrence ends before start date');}
  if (a.title !== void 0) out.title = a.title.trim();
  if (a.description !== void 0) out.content = a.description;
  if (a.excerpt !== void 0) out.excerpt = a.excerpt;
  if (a.category_ids !== void 0) out.abm_category = a.category_ids;
  if (a.media_id !== void 0) out.featured_media = a.media_id;
  const meta = {};
  for (const [from2, to] of [["date", "abm_event_date"], ["start_time", "abm_event_time_start"], ["end_time", "abm_event_time_end"], ["cover", "abm_event_cost"]]) if (a[from2] !== void 0) meta[to] = a[from2];
  if (Object.keys(meta).length) out.meta = meta;
  return out;
}
function slim(e) {
  if (!e || typeof e !== "object") return e;
  return { id: e.id, title: e.title?.raw ?? e.title?.rendered ?? "", status: e.status, link: e.link, slug: e.slug, description: e.content?.raw ?? e.content?.rendered ?? "", excerpt: e.excerpt?.raw ?? e.excerpt?.rendered ?? "", featured_media: e.featured_media, abm_category: e.abm_category, meta: e.meta, abm_occurrences: e.abm_occurrences, rule: e.rule, flyer_changeovers: e.flyer_changeovers, skipped: e.skipped, fingerprint: e.fingerprint };
}
async function checkDuplicate(env2, a, exclude = 0) {
  const title = a.title.trim().toLowerCase();
  for (const status of ["publish", "draft", "pending", "future", "private"]) {
    for (let page = 1; page <= 100; page++) {
      const q = new URLSearchParams({ context: "edit", status, page: String(page), per_page: "100", search: a.title, _fields: "id,title,meta,status,abm_occurrences" });
      const list = await wp(env2, "/wp-json/wp/v2/abm_event?" + q);
      const collision = list.find((x) => x.id !== exclude && (x.title?.raw || x.title?.rendered || "").trim().toLowerCase() === title && (a.recurrence?.type || x.meta?.abm_event_date === a.date || x.abm_occurrences?.dates?.includes(a.date)));
      if (collision) fail("Duplicate event found: ID " + collision.id + " (" + status + "). Edit the existing event instead.");
      if (page >= list.totalPages && list.length < 100) break;
      if (page >= list.totalPages && list.totalPages > 1) break;
      if (page === 100) fail("Duplicate scan limit exceeded; manual review required");
    }
  }
}
async function current(env2, id) {
  if (!integer(id)) fail("Positive integer event ID required");
  return wp(env2, "/wp-json/wp/v2/abm_event/" + id + "?context=edit");
}
async function tool(name, a, env2) {
  assertFields(a, TOOL_SPEC.find((t) => t.name === name) ? Object.keys(TOOL_SPEC.find((t) => t.name === name).inputSchema.properties) : []);
  if (a.category_ids) {
    const categories = await wp(env2, "/wp-json/wp/v2/abm_category?per_page=100");
    if (!a.category_ids.every((id) => categories.some((c) => c.id === id))) fail("Unknown category ID");
  }
  switch (name) {
    case "connection_status": {
      const status = { worker_ready: Boolean(env2.MCP_API_KEY), wordpress_credentials_configured: wpCredentials(env2).every(Boolean) };
      if (status.wordpress_credentials_configured) {
        try {
          const me = env2.WP_API_MODE === "agent-v1" ? await wpRaw(env2, "/wp-json/abm/v1/events?per_page=1") : await wp(env2, "/wp-json/wp/v2/users/me?context=edit");
          status.wordpress_authenticated = true;
          status.api_mode = env2.WP_API_MODE === "agent-v1" ? "agent-v1" : "legacy";
          if (me.id) status.wp_user_id = me.id;
        } catch (e) {
          status.wordpress_authenticated = false;
          status.error = e.message;
        }
      }
      return status;
    }
    case "list_events": {
      assertFields(a, ["status", "search", "per_page"]);
      let { search = "", status = "publish", per_page = 30 } = a;
      if (!["publish", "draft", "pending", "future", "private"].includes(status)) fail("Invalid event status");
      if (typeof search !== "string" || search.length > 200) fail("Invalid search");
      per_page = Math.min(100, Math.max(1, Number(per_page) || 30));
      const q = new URLSearchParams({ context: "edit", status, per_page: String(per_page), _fields: "id,title,status,link,meta,featured_media,abm_category" });
      if (search) q.set("search", search);
      return (await wp(env2, "/wp-json/wp/v2/abm_event?" + q)).map(slim);
    }
    case "get_event": {
      assertFields(a, ["id"]);
      return slim(await current(env2, a.id));
    }
    case "get_media": {
      if (env2.WP_API_MODE !== "agent-v1") fail("Media lookup requires agent mode; legacy fallback is disabled");
      if (!integer(a.id)) fail("Positive integer media ID required");
      return wpRaw(env2, "/wp-json/abm/v1/media/" + a.id);
    }
    case "update_existing_event": {
      if (env2.WP_API_MODE !== "agent-v1") fail("Existing event edits require agent mode; legacy fallback is disabled");
      if (!integer(a.id)) fail("Positive integer event ID required");
      if (typeof a.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(a.fingerprint)) fail("Current event fingerprint required");
      if (a.dry_run !== void 0 && typeof a.dry_run !== "boolean") fail("dry_run must be a boolean");
      const { fingerprint, dry_run, ...details } = a;
      normalizeEvent(details, false);
      if (!Object.keys(existingFields).some((k) => a[k] !== void 0)) fail("No changes provided");
      const body = { fingerprint };
      for (const key of ["title", "description", "start_time", "end_time", "media_id"]) if (a[key] !== void 0) body[key] = key === "title" ? a[key].trim() : a[key];
      if (a.cover !== void 0) body.cover = { mode: a.cover === "none" ? "none" : a.cover === "" ? "" : "amount", value: a.cover === "none" ? "" : a.cover };
      if (dry_run !== void 0) body.dry_run = dry_run;
      return wpRaw(env2, "/wp-json/abm/v1/events/" + a.id + "/update-checked", { method: "POST", body, classified: true });
    }
    case "reschedule_event":
    case "unpublish_event":
    case "set_series_flyer_from": {
      if (env2.WP_API_MODE !== "agent-v1") fail("Calendar changes require agent mode; legacy fallback is disabled");
      const move = name === "reschedule_event";
      const flyer = name === "set_series_flyer_from";
      const keys = move ? ["date", "start_time", "end_time"] : flyer ? ["from_date", "media_id"] : [];
      assertFields(a, ["id", "fingerprint", "dry_run", ...keys]);
      if (!integer(a.id)) fail("Positive integer event ID required");
      if (typeof a.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(a.fingerprint)) fail("Current event fingerprint required");
      if (a.dry_run !== undefined && typeof a.dry_run !== "boolean") fail("dry_run must be a boolean");
      if (move) {
        if (!validDate(a.date)) fail("Invalid date, use YYYY-MM-DD");
        if (a.start_time !== undefined && !(typeof a.start_time === "string" && TIME_RE.test(a.start_time))) fail("Invalid start time");
        if (a.end_time !== undefined && !validTime(a.end_time)) fail("Invalid end time");
      }
      if (flyer && (!validDate(a.from_date) || !Number.isSafeInteger(a.media_id) || a.media_id < 0)) fail("Valid first occurrence date and media ID required");
      const body = { fingerprint: a.fingerprint };
      for (const key of ["dry_run", ...keys]) if (a[key] !== undefined) body[key] = a[key];
      const route = move ? "reschedule-checked" : flyer ? "flyer-changeover-checked" : "unpublish-checked";
      const result = await wpRaw(env2, "/wp-json/abm/v1/events/" + a.id + "/" + route, { method: "POST", body, classified: true });
      if (name === "unpublish_event" && result?.outcome === "applied") {
        // A dry run projects the same verdict but still returns a live event.
        const preview = a.dry_run === true;
        if (Boolean(result.details?.dry_run) !== preview || result.event?.id !== a.id ||
            result.event.status !== (preview ? "publish" : "draft") ||
            !validDate(result.event.date) || result.removed?.length !== 1 ||
            result.removed[0] !== result.event.date || result.added?.length !== 0) {
          fail("Could not verify the one-off cancellation. Read the event again before retrying.");
        }
      }
      return result;
    }
    case "list_categories": {
      assertFields(a, []);
      return wp(env2, "/wp-json/wp/v2/abm_category?per_page=100&_fields=id,name,slug,count");
    }
    case "create_event_draft": {
      if(a.recurrence!==undefined&&env2.WP_API_MODE!=='agent-v1')fail('Recurrence requires agent mode');
      const body = normalizeEvent(a, true);
      await checkDuplicate(env2, a);
      return slim(await wp(env2, "/wp-json/wp/v2/abm_event", { method: "POST", body: { ...body, status: "draft" } }));
    }
    case "update_event_draft": {
      if(a.recurrence!==undefined&&env2.WP_API_MODE!=='agent-v1')fail('Recurrence requires agent mode');
      const body = normalizeEvent(a, false);
      const e = await current(env2, a.id);
      if (e.status !== "draft") fail("Refusing to modify a non-draft event");
      if (e.abm_occurrences?.locked && ["date", "start_time", "end_time", "recurrence"].some((k) => a[k] !== void 0)) fail("Imported occurrence dates are locked; cannot change scheduling metadata");
      if (a.title !== void 0 || a.date !== void 0) await checkDuplicate(env2, { title: a.title ?? e.title?.raw ?? e.title?.rendered, date: a.date ?? e.meta?.abm_event_date }, a.id);
      if (!Object.keys(body).length) fail("No changes provided");
      return slim(await wp(env2, "/wp-json/wp/v2/abm_event/" + a.id, { method: "POST", body }));
    }
    case "upload_flyer": {
      assertFields(a, ["filename", "mime_type", "base64_data", "event_id"]);
      if (typeof a.filename !== "string" || !/^[-\w. ]+\.(jpe?g|png|webp)$/i.test(a.filename) || a.filename.length > 140) fail("Invalid image filename");
      const extensions = { "image/jpeg": /\.jpe?g$/i, "image/png": /\.png$/i, "image/webp": /\.webp$/i };
      if (!extensions[a.mime_type]?.test(a.filename)) fail("Image MIME/filename mismatch");
      if (typeof a.base64_data !== "string" || a.base64_data.length > 7e6 || !/^[A-Za-z0-9+/=]+$/.test(a.base64_data)) fail("Invalid base64 image");
      const raw = atob(a.base64_data);
      if (raw.length > 5242880) fail("Image exceeds 5 MiB limit");
      const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
      const png = bytes.length > 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v);
      const jpg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
      const webp = bytes.length > 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
      if (!{ "image/jpeg": jpg, "image/png": png, "image/webp": webp }[a.mime_type]) fail("Image content does not match declared type");
      if (a.event_id !== void 0) {
        const e = await current(env2, a.event_id);
        if (e.status !== "draft") fail("Can attach flyer only to drafts");
      }
      const attachment = await wp(env2, "/wp-json/wp/v2/media", { method: "POST", headers: { "content-type": a.mime_type, "content-disposition": 'attachment; filename="' + a.filename + '"' }, body: bytes });
      let updated_event = null;
      if (a.event_id !== void 0) {
        updated_event = slim(await wp(env2, "/wp-json/wp/v2/abm_event/" + a.event_id, { method: "POST", body: { featured_media: attachment.id } }));
      }
      return { media_id: attachment.id, source_url: attachment.source_url, attached_event: updated_event };
    }
    case "preview_event": {
      assertFields(a, ["id"]);
      const e = await current(env2, a.id);
      if (e.status !== "draft") fail("Expected draft event");
      const preview = env2.WP_API_MODE === "agent-v1" ? await wpRaw(env2, "/wp-json/abm/v1/events/" + a.id + "/preview") : null;
      if (env2.WP_API_MODE === "agent-v1" && typeof preview?.preview_url !== "string") fail("Agent preview link is unavailable; legacy fallback is disabled");
      const { capturePreview: capturePreview2 } = await import('./preview.mjs');
      return { event: slim(e), edit_url: SITE + "/wp-admin/post.php?post=" + e.id + "&action=edit", screenshot: await capturePreview2(env2, e.id, e.meta?.abm_flyer_url, preview?.preview_url) };
    }
    case "publish_event": {
      if (env2.WP_API_MODE === "agent-v1") {
        if (!integer(a.id) || a.confirmation !== "PUBLISH " + a.id) fail("Publishing requires explicit confirmation: PUBLISH " + a.id);
        const existing2 = await wpRaw(env2, "/wp-json/abm/v1/events/" + a.id);
        if (existing2.status !== "draft") fail("Only drafts can be published using this tool");
        const hash2 = existing2.fingerprint;
        if (typeof hash2 !== "string" || !/^[a-f0-9]{64}$/.test(hash2)) fail("Agent API did not return a valid draft fingerprint");
        if (!validDate(existing2.date) || !validTime(existing2.start_time) || existing2.start_time === "close" || !validTime(existing2.end_time)) fail("Event is incomplete and cannot be published");
        // Owner-authorized write; exact fingerprint is checked atomically by WordPress.
        const result = await wpRaw(env2, "/wp-json/abm/v1/events/" + a.id + "/publish-reviewed", { method: "POST", body: { fingerprint: hash2 } });
        if (result.outcome !== "applied") return result;
        if (result.event?.status !== "publish") fail("Publication response did not confirm a published event");
        return result;
      }
      assertFields(a, ["id", "confirmation"]);
      if (!integer(a.id) || a.confirmation !== "PUBLISH " + a.id) fail("Publishing requires explicit confirmation: PUBLISH " + a.id);
      const existing = await current(env2, a.id);
      if (existing.status !== "draft") fail("Only drafts can be published using this tool");
      if (!env2.AUTH_SERVER?.publicationApproval) fail("Owner publication approval is not configured");
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(existing)))), (v) => v.toString(16).padStart(2, "0")).join("");
      const approval = await env2.AUTH_SERVER.publicationApproval(a.id, hash, existing.title?.raw ?? existing.title?.rendered);
      if (!approval.approved) return { ...approval, status: "draft", notice: "Owner must approve this saved draft in the authenticated page before publication." };
      if (!validDate(existing.meta?.abm_event_date) || !validTime(existing.meta?.abm_event_time_start) || !validTime(existing.meta?.abm_event_time_end)) fail("Event is incomplete and cannot be published");
      return slim(await wp(env2, "/wp-json/wp/v2/abm_event/" + a.id, { method: "POST", body: { status: "publish" } }));
    }
    default:
      fail("Unknown MCP tool: " + name);
  }
}
export default {
  async fetch(req, env2) {
    const url = new URL(req.url);
    if (url.pathname === "/health" && req.method === "GET") return reply({ service: "slims-event-mcp", configured: Boolean(env2.MCP_API_KEY), wp_configured: Boolean(env2.WP_USERNAME && env2.WP_APP_PASSWORD) });
    if (url.pathname !== "/mcp") return reply({ error: "Not found" }, 404);
    if (!env2.MCP_API_KEY || env2.MCP_API_KEY.length < 24) return reply({ error: "MCP server is not provisioned" }, 503);
    if (!await authorized(req, env2)) return reply({ error: "Unauthorized" }, 401, { "www-authenticate": 'Bearer realm="Slims Event Manager"' });
    if (req.method === "GET") return reply({ error: "Use Streamable HTTP POST" }, 405, { "allow": "POST" });
    if (req.method !== "POST") return reply({ error: "Method not allowed" }, 405, { "allow": "POST" });
    if (Number(req.headers.get("content-length") || 0) > 74e5) return reply({ error: "Payload too large" }, 413);
    let data;
    try {
      data = await req.json();
    } catch {
      return reply({ error: "Invalid JSON" }, 400);
    }
    if (!data || typeof data !== "object" || Array.isArray(data) || typeof data.method !== "string") return reply({ jsonrpc: "2.0", id: data?.id ?? null, error: error(-32600, "Invalid JSON-RPC request") }, 400);
    const id = data.id ?? null;
    if (data.method.startsWith("notifications/") || id === null) return new Response(null, { status: 202, headers: { "cache-control": "no-store" } });
    try {
      let result;
      switch (data.method) {
        case "initialize":
          result = { protocolVersion: "2025-06-18", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "slims-event-manager", version: "0.4.0" } };
          break;
        case "ping":
          result = {};
          break;
        case "tools/list":
          result = { tools: TOOL_SPEC };
          break;
        case "tools/call": {
          const name = data.params?.name, args = data.params?.arguments ?? {};
          try {
            const value = await tool(name, args, env2);
            const screenshot = value?.screenshot;
            if (screenshot) delete value.screenshot;
            result = { content: [{ type: "text", text: JSON.stringify(value) }, ...screenshot ? [{ type: "image", data: screenshot.data, mimeType: screenshot.mimeType }] : []], isError: false };
          } catch (e) {
            result = { content: [{ type: "text", text: e instanceof Error ? e.message : "Tool failed" }], isError: true };
          }
          break;
        }
        default:
          return reply({ jsonrpc: "2.0", id, error: error(-32601, "Method not found") });
      }
      return reply({ jsonrpc: "2.0", id, result });
    } catch (e) {
      return reply({ jsonrpc: "2.0", id, error: error(-32603, "Internal server error") }, 500);
    }
  }
};
