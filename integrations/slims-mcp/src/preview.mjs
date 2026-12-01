import puppeteer from '@cloudflare/puppeteer';
const SITE = 'https://slimsdivebar.com';
export async function capturePreview(env2, id, expectedFlyerUrl, agentPreviewUrl) {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error("Invalid preview ID");
  if (!env2.BROWSER) throw new Error("Browser renderer is not provisioned");
  const url = agentPreviewUrl || SITE + "/?post_type=abm_event&p=" + id + "&preview=true&abm_private_preview=1";
  if (agentPreviewUrl) {
    const target = new URL(agentPreviewUrl);
    if (target.origin !== SITE || target.pathname !== "/" || target.searchParams.get("abm_preview") !== String(id) || !target.searchParams.get("abm_token")) throw new Error("Invalid agent preview URL");
  }
  const browser = await puppeteer.launch(env2.BROWSER);
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 1100, deviceScaleFactor: 1 });
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on("request", async (request) => {
      try {
        const target = new URL(request.url());
        if (request.isNavigationRequest()) {
          if (request.url() !== url) return request.abort();
          const response2 = await fetch(url, { headers: { ...!agentPreviewUrl ? { authorization: "Basic " + btoa(env2.WP_USERNAME + ":" + env2.WP_APP_PASSWORD) } : {}, "user-agent": "ArkonProbe/1.0 (+bot; verification request, not a visitor)" }, redirect: "manual" });
          if (!response2.ok) return request.abort();
          return request.respond({ status: response2.status, contentType: "text/html", body: await response2.text() });
        }
        if (target.hostname === "cdn.slimsdivebar.com" && target.protocol === "http:") return request.continue({ url: request.url().replace(/^http:/, "https:") });
        if (target.protocol !== "https:" || !["slimsdivebar.com", "www.slimsdivebar.com", "cdn.slimsdivebar.com", "fonts.googleapis.com", "fonts.gstatic.com"].includes(target.hostname)) return request.abort();
        return request.continue();
      } catch {
        await request.abort().catch(() => {
        });
      }
    });
    const response = await page.goto(url, { waitUntil: "networkidle0", timeout: 3e4 });
    if (!response?.ok()) throw new Error("Authenticated WordPress preview failed");
    const details = await page.evaluate(() => ({ title: document.querySelector("h1")?.textContent, images: Array.from(document.images).map((img) => ({ src: img.currentSrc || img.src, loaded: img.complete && img.naturalWidth > 0 })) }));
    if (!details.title) throw new Error("WordPress template did not render an event title");
    const expectedName = expectedFlyerUrl ? new URL(expectedFlyerUrl).pathname.split("/").pop().replace(/\.[^.]+$/, "") : null;
    if (expectedName && !details.images.some((img) => img.loaded && new URL(img.src).pathname.includes(expectedName))) throw new Error("Event flyer did not load in the actual WordPress preview");
    const data = await page.screenshot({ type: "png", encoding: "base64", fullPage: true });
    return { data, mimeType: "image/png", rendered_title: details.title, flyer_visible: true };
  } finally {
    await browser.close();
  }
}
