import {OAuthResourceServer, insufficientScope} from '@cloudflare/workers-oauth-provider';
import {env} from 'cloudflare:workers';
import bridge from './index.mjs';
import {allowedTools, writeTools} from './tool-access.mjs';
export default new OAuthResourceServer({
  resourceMetadata: {
    resource: env.MCP_SERVER_URL,
    authorization_servers: [env.AUTH_SERVER_URL]
  },
  requiredScopes: ["mcp:read"],
  validateToken: /* @__PURE__ */ __name((env2) => env2.AUTH_SERVER.validateToken, "validateToken"),
  handler: {
    async fetch(request, env2, ctx) {
      if (!ctx.auth?.scope?.includes("mcp:read")) {
        return insufficientScope(ctx.auth, ["mcp:read"]);
      }
      const url = new URL(request.url);
      if (url.pathname === "/health") {
        return new Response(JSON.stringify({ service: "slims-event-mcp", oauth: true }), {
          headers: { "content-type": "application/json", "cache-control": "no-store" }
        });
      }
      if (url.pathname !== "/mcp") return new Response("Not found", { status: 404 });
      if (request.method === "POST") {
        let rpc;
        try {
          rpc = await request.clone().json();
        } catch {
          return new Response("Invalid JSON", { status: 400 });
        }
        const name = rpc?.params?.name;
        if (rpc?.method === "tools/call") {
          if (!allowedTools.has(name)) return new Response("Unknown tool", { status: 400 });
          if (writeTools.has(name) && !ctx.auth.scope.includes("mcp:write")) {
            return insufficientScope(ctx.auth, ["mcp:write"]);
          }
        }
      }
      if (typeof env2.MCP_API_KEY !== "string" || env2.MCP_API_KEY.length < 24) {
        return new Response("Service not provisioned", { status: 503 });
      }
      const headers = new Headers(request.headers);
      headers.set("authorization", "Bearer " + env2.MCP_API_KEY);
      return bridge.fetch(new Request(request, { headers }), env2);
    }
  }
});
