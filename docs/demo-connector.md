# Throwaway demo instance for a real connector test

Use this to prove the connector round trip (dynamic registration, consent, token, one tool call)
from a real Claude or ChatGPT account without exposing real projects and without touching
production. Everything runs locally behind a free quick tunnel, the database is disposable and the
data is fictional.

## What it needs

- Node 22 and pnpm.
- A local PostgreSQL (Docker image `postgres:17` or a local cluster). Nothing hosted, no account.
- `cloudflared` for a quick tunnel (`cloudflared tunnel --url http://127.0.0.1:3001`). Quick tunnels
  need no account and cost nothing; the URL is random and dies with the process.
- No model keys: the seed passes `analyze: false`, so no Gemini or gateway call happens.

## Why the tool gate

`MCP_TOOL_ALLOWLIST` is a demo-only gate: when it is set, `tools/list` advertises only the named
tools, the consent page says which tools the installation allows, and every `tools/call` outside
the list is rejected with `TOOL_NOT_ALLOWED` before dispatch, for every credential. Setting it to
`list_projects` means the connector can read the project list and nothing else: no exports, no
signed links, no writes, and nothing else advertised.

## Steps

1. Install and build:

   ```bash
   pnpm install
   pnpm --filter @scopeprofit/contracts run build
   ```

2. Start a disposable database (Docker example, port 5545 to avoid clashing with a local one):

   ```bash
   docker run --rm -d --name scopeprofit-demo-db -p 5545:5432 \
     -e POSTGRES_PASSWORD=demo -e POSTGRES_DB=scopeprofit_demo postgres:17
   ```

3. Environment for the API (write it to `.env` at the repo root; `PUBLIC_API_URL` is read at
   startup, so it must already be the tunnel URL when the process starts):

   ```bash
   DATABASE_URL=postgresql://postgres:demo@127.0.0.1:5545/scopeprofit_demo
   ENCRYPTION_KEY=<32 random bytes, base64>
   PUBLIC_API_URL=https://<random>.trycloudflare.com
   PORT=3001
   STORAGE_ROOT=/tmp/scopeprofit-demo-storage
   MCP_TOOL_ALLOWLIST=list_projects
   ```

4. Open the tunnel first, so the URL exists before the API starts:

   ```bash
   cloudflared tunnel --url http://127.0.0.1:3001
   ```

   Copy the `https://<random>.trycloudflare.com` URL into `PUBLIC_API_URL`. If the tunnel restarts,
   the URL changes and the connector has to be added again.

5. Migrate, build and start:

   ```bash
   pnpm --filter @scopeprofit/api run db:migrate
   pnpm --filter @scopeprofit/api run build
   node apps/api/dist/src/main.js
   ```

6. Issue the demo key (printed once, demo database only):

   ```bash
   pnpm --filter @scopeprofit/api run mcp:keys create --email demo@scopeprofit.test --label claude-demo
   ```

7. Seed two fictional projects:

   ```bash
   node apps/api/scripts/demo-seed.mjs --url https://<random>.trycloudflare.com/api/mcp --key sp_live_...
   ```

   The script refuses any host that is not localhost or `*.trycloudflare.com`.

8. Connect from the real account: add a custom connector with the URL
   `https://<random>.trycloudflare.com/api/mcp`, sign in with OAuth and automatic registration
   (DCR), and paste the demo key on the consent page. Ask it to list the projects.

9. Tear down: stop the tunnel, stop the API, `docker rm -f scopeprofit-demo-db`, and delete
   `/tmp/scopeprofit-demo-storage`. The key lives only in the disposable database.

## What this proves and what it does not

- Proves: the account can add the connector, register dynamically, complete consent with a key, get
  a token and call a tool over the public HTTPS endpoint.
- Does not prove: behaviour against production data, any write path (blocked on purpose), export
  links, or persistence beyond the demo database.
- While the tunnel is up, anyone who learns the URL can reach the endpoint. Only `list_projects` is
  allowed, the data is fictional and the database is thrown away, so keep the window short.
