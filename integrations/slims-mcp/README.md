# Slim's Event Manager — ChatGPT/MCP Integration

This integration manages the existing [Arkon Event Manager](../../) calendar through its guarded WordPress API. The resource Worker uses the dedicated Event Agent in `agent-v1` mode. It supports private draft previews, publication and checked one-off cancellations within a delegated batch.

## WordPress data model

The adapter translates these event fields to the restricted `/wp-json/abm/v1` routes. In agent mode, checked operations never fall back to generic WordPress writes.

- Events: `/wp-json/wp/v2/abm_event`, custom post type `abm_event`.
- Categories: `/wp-json/wp/v2/abm_category`.
- Image uploads: `/wp-json/wp/v2/media`; set `featured_media` on the event.
- Event data: `meta.abm_event_date` (YYYY-MM-DD), `meta.abm_event_time_start` and `meta.abm_event_time_end` (HH:mm, or `close` for end), `meta.abm_event_cost` (`none` for no cover).
- Server-side REST save hook rebuilds occurrence records; the public calendar lists only published posts.
- An event ending at 02:00 after starting at 13:00 belongs to the **starting** date; the plugin handles overnight rollover. Imported multiple-date occurrence sets may be locked, inspect `abm_occurrences.locked` before editing a date.

## Components

- `src/index.mjs`: limited WordPress REST proxy and fourteen MCP tools. Has an internal bearer check; do not expose this file directly as the deployed Worker entrypoint.
- `src/oauth.mjs`: **public-facing** MCP resource server. Validates OAuth access tokens over a Cloudflare Worker Service Binding, requests `mcp:read` and `mcp:write`, and then invokes the internal proxy.
- `auth-server/src/index.mjs`: OAuth authorization server, restricted to a single owner passphrase. Handles client registration, token issuance, and grants using `OAUTH_KV`.
- `auth-server/wrangler.jsonc` + `wrangler.jsonc`: distinct Cloudflare Workers.
- `plugin/`: private ChatGPT plugin manifest and MCP connection. Install only after OAuth is deployed and verified.
- [Slim’s event management skill](skills/slims-event-management/SKILL.md) and its offline Google Docs request planner. The complete folder also ships in `plugin/skills/`.

## Work orders

Follow the skill from intake through public verification and the final update to the original Google Doc. The Drive connection handles the work order and original artwork. The WordPress bridge does not need Drive access. The [planner](skills/slims-event-management/scripts/work-order.mjs) only emits revision-checked text highlights for the selected task lines. It has no network access or credentials. Apply the reviewed requests through the Docs connector and skip empty batches.

Edit `skills/slims-event-management/` first, mirror the full folder under `plugin/skills/` and run `npm run check`. The tests compare both copies and exercise the packaged planner. For a workflow-only update, release the skill with the account plugin and refresh any local copy. Leave the Worker and WordPress versions unchanged. Keep real work orders, document IDs, flyer files and audit records out of the public repository.

## Deploy (requires an authorized operator)

The site owner must create a **dedicated WordPress Application Password**. Do this in WordPress under **Users > Profile > Application Passwords**. Use a dedicated account with event-editing and media-upload capabilities; do not put the password into chat, email, GitHub, a JSON config, or logs.

1. Clone this repository onto an authenticated workstation and change into `integrations/slims-mcp`. Install dependencies with `npm install`. Run `npm run check`.
2. Configure Wrangler authentication to the correct Cloudflare account (account ID `a9d568c89915ded6a37945f39b908475`, subdomain `arkoninteractive`).
3. The OAuth KV namespace was already created: `slims-event-oauth` = `cc69e46a5a1a4351a9b34ff8dafba0ee`. **Don't create a duplicate.** Its binding is present in `auth-server/wrangler.jsonc`.
4. Deploy the authorization server first: `npm run deploy:auth`.
5. From `integrations/slims-mcp`, set the strong owner sign-in secret interactively:
   ```sh
   npx wrangler secret put AUTH_LOGIN_SECRET -c auth-server/wrangler.jsonc
   ```
   Use a newly generated strong passphrase (at least 24 random characters), retained securely by the site owner. It is only used during the browser's OAuth approval screen.
6. Deploy the MCP resource server: `npm run deploy:mcp`.
7. Set its secrets **interactively**, using the corresponding `-c wrangler.jsonc` on each command:
   ```sh
   npx wrangler secret put MCP_API_KEY -c wrangler.jsonc
   npx wrangler secret put WP_AGENT_USERNAME -c wrangler.jsonc
   npx wrangler secret put WP_AGENT_APP_PASSWORD -c wrangler.jsonc
   ```
   `MCP_API_KEY` must be an independent randomly generated value at least 24 characters long. It is used only between the OAuth-validated handler and the internal WordPress bridge, **not** placed in the plugin manifest.
8. Test the **OAuth-protected** `https://slims-event-mcp.arkoninteractive.workers.dev/mcp` endpoint from an MCP inspector. Unauthenticated requests must be rejected with a protected-resource authorization challenge. On successful owner authorization, verify `tools/list` and `connection_status`. **Do not test by publishing.**
9. Install the private ChatGPT plugin from `plugin/` and complete OAuth in the account connection flow. Confirm the skill is discoverable and the expected tools are available. Use an isolated site for test writes.
10. Verify `preview_event` with an authorized draft and check that it stays off the public calendar. If the private WordPress rendering fails, report the error and check the saved record independently.

## Security and limitations

- The WordPress Application Password gives the dedicated WP account whatever WordPress capabilities that account already holds; create a restricted role rather than sharing the owner/admin password.
- A simple passphrase-protected authorization form is provided for initial single-owner use. **Before production, configure Cloudflare rate limiting and consider moving owner login to Cloudflare Access or a stronger identity provider.** Do not enable broader workspace sharing until stronger account identity and per-user authorization exist.
- Do not add the dedicated WordPress credential to Cloudflare page variables, GitHub secrets that build untrusted pull requests, or ChatGPT messages. Use Worker encrypted secrets.
- `upload_flyer` accepts base64 JPEG/PNG/WebP up to 5 MiB and validates file signatures. Some ChatGPT surfaces do not pass uploaded file bytes directly into MCP arguments; add a supported file attachment workflow if needed.
- A request to carry out a defined batch covers its clear additions and removals. The caller supplies `PUBLISH <id>` for each verified draft. A review-only request permits reads and previews only.
- Avoid edits to locked imported recurrence data, as those event dates are preserved in the occurrence table.

## Tool list

`connection_status`, `list_events`, `get_event`, `get_media`, `list_categories`, `create_event_draft`, `update_event_draft`, `update_existing_event`, `reschedule_event`, `unpublish_event`, `set_series_flyer_from`, `upload_flyer`, `preview_event`, `publish_event`.


## Guarded live calendar changes

The Worker and WordPress plugin are versioned together in this repository. The
resource Worker uses the existing auth service, browser binding and restricted
WordPress agent credentials. Keep those values in Cloudflare; never add secrets
to this repository or replace the auth Worker when deploying resource-only edits.

- Deploy the WordPress plugin containing the checked calendar endpoints before
  activating the corresponding resource Worker. Test on an isolated WordPress
  instance, including stale fingerprints, duplicate date protection, cancellation
  approval, and preserving unrelated recurring occurrences.
- `reschedule_event` moves one upcoming, published, unlocked one-off in place.
  Supply the fingerprint from `get_event`, the new local date, and optional times.
- Arkon Event Manager 3.3.0 for WordPress adds **Events > Settings > Event Agent > One-off cancellations**.
  Enabling it allows `unpublish_event` with the current fingerprint to return
  one upcoming, unlocked, published one-off to draft. The event ID, metadata and
  flyer stay available. Repeat rules, locked dates and past events are excluded.
  Disabling it restores the approval queue. A pending result leaves the show live.
  Generic status and trash operations retain their own approval rules.
- `set_series_flyer_from` changes the flyer starting on an exact upcoming date on a rule-driven series. Earlier dates retain their artwork; a later changeover takes precedence. Pass media ID 0 to clear a changeover.
- Use `dry_run: true` first. Read back both the event and the resulting calendar
  dates after execution. Do not use a generic WordPress write or create a second
  post as fallback. Only mark a source tracker line complete after verification.
- After deploying, verify OAuth, tool discovery, and the existing read/preview
  routes as well as checked calendar dry runs. Keep the prior deploy and plugin backup
  available for rollback. Do not attempt a production test mutation on an event
  that has not been approved.
