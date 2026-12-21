# ScopeProfit MCP server

ScopeProfit runs as a [Model Context Protocol](https://modelcontextprotocol.io) server. Any MCP host (ChatGPT, Claude, Cursor, a Grok/xAI bot, an internal agent built with the OpenAI or Anthropic SDK, etc.) can create scoping projects, feed in what the client said, read and edit the template 7.1 document, approve it and export PDF/DOCX.

- **Remote:** Streamable HTTP at `POST {PUBLIC_API_URL}/api/mcp` (stateless, JSON responses).
- **Local:** stdio, `pnpm --filter @scopeprofit/api run mcp:stdio`.
- **Implementation:** xmcp 1.9 file-based tools with the NestJS HTTP adapter and stdio runtime. The official TypeScript SDK supplies the existing OAuth middleware; code is in `apps/api/src/modules/mcp/`.

## Tools

| Tool                     | Kind        | What it does                                                                                                            |
| ------------------------ | ----------- | ----------------------------------------------------------------------------------------------------------------------- |
| `list_projects`          | read        | Projects with status, TLDR and blocking-question count (archived hidden unless asked).                                  |
| `create_project`         | write       | New project (`name`, optional `client_name` as display label for documents).                                            |
| `get_project`            | read        | Lifecycle + agent status, brief/document versions, counts. Use it to poll.                                              |
| `add_client_input`       | write       | Client text and/or public image URLs (JPEG/PNG/WebP, ≤10 MB, ≤5), stored verbatim as citable messages.                  |
| `get_conversation`       | read        | Stored messages with ids (needed to cite requirement sources).                                                          |
| `get_input_image`        | read        | A stored screenshot/sketch as native MCP image content (`fileId` from `get_conversation`).                              |
| `get_tldr`               | read        | Summary, requirement count, top blocking questions, red risks, total hour range.                                        |
| `list_pending_questions` | read        | Open questions; `blocksEstimate=true` blocks approval.                                                                  |
| `answer_question`        | write       | Stores the client's answer as a message, removes the question, regenerates the document.                                |
| `get_scope_document`     | read        | Template 7.1 rendered as Markdown + structured brief + `briefVersion`.                                                  |
| `update_scope_section`   | write       | Replaces one section (optimistic lock on `expected_version`), validates it, saves a document draft.                     |
| `approve_scope`          | destructive | Approves the current document version and locks the project; approval never emails the client.                          |
| `export_document`        | write       | Signed, expiring download URL for `pdf`, `docx` or `md`; can regenerate and persist the document.                       |
| `get_quote`              | read        | Quote of a project: status, currency, priced module lines, payment milestones, terms, validity and totals.              |
| `save_quote`             | write       | Create or update the DRAFT quote from scope estimates or explicit lines, priced only with the professional's rate card. |
| `export_quote`           | read        | Signed, expiring download URL for the quote as `pdf` or `docx`.                                                         |
| `decide_quote`           | destructive | Record the client's answer (`accepted`/`rejected`); the professional shares the link and registers the outcome.         |
| `archive_project`        | destructive | Archives (locks) a project.                                                                                             |
| `log_change_request`     | write       | Logs a change the client asks for, before or after approval, classified `in_scope` / `out_of_scope` / `ambiguous`.      |
| `list_change_requests`   | read        | Change requests of a project.                                                                                           |

### Quotes

Each project has at most one quote (`draft` -> `sent` -> `accepted`/`rejected`). Build it with `save_quote`: `from_estimates: true` prices the approved scope estimates, or pass explicit `lines` with hour ranges. Amounts are always computed from the professional's own rate card (`rate_card` in the call, or the saved default) - ScopeProfit never suggests prices. `milestones` split payment by percent (they must sum 100) or by fixed amount; `terms` and `valid_until` carry the commercial conditions in plain language (`valid_until` cannot be in the past). Only draft quotes change: once sent, accepted or rejected, edits return `QUOTE_NOT_DRAFT`, while exporting the PDF or DOCX keeps working. `export_quote` returns a signed, expiring download URL (PDF or DOCX); review the quote before sharing the link. There is no client portal: the professional shares the link themselves and records the client's answer with `decide_quote` (deciding a draft marks it sent first).

Your default rate card is managed through `save_quote` itself: passing `rate_card` upserts the default used by later `from_estimates` pricing. There is no separate rate-card tool.

Domain errors come back as tool results with `isError: true` and a stable code (`VERSION_CONFLICT`, `PROJECT_LOCKED`, `ESTIMATE_BLOCKED`, `INVALID_REQUIREMENT_SOURCE`, …) so the model can recover. Tools carry `readOnlyHint` / `destructiveHint` annotations so hosts can skip or require confirmation.

### Client identity

There are no client accounts, client logins or delivery emails. The professional drives everything: pass `client_name` to `create_project` when the client or company name is known and it appears as a display label in scope and quote documents. The professional shares signed export links themselves and records outcomes with `decide_quote`.

### Two ways to fill the scope

1. **Host LLM drafts the scope** (no extra AI key): call `add_client_input` (default `analyze: false`), then fill sections with `update_scope_section`. Requirements are rejected unless `source` is an exact quote of the message referenced by `sourceMessageId`.
2. **Server-side agent** (LangGraph + Gemini, as in v1): explicitly set `analyze: true`; the background worker re-diagnoses the project. Requires the owner's Gemini key (`mcp:keys set-ai-key`) and `AI_GATEWAY_API_KEY`. Poll `get_project` until `agentStatus` is `idle`.

### Input analysis default

`add_client_input` stores evidence without queuing server-side analysis unless `analyze: true` is explicitly passed. Existing callers that relied on omitted `analyze` to run the background agent must now pass `true`. This keeps the host-first MCP workflow usable without an extra AI key and avoids a second provider call by default. Configured server-side analysis remains available.

After `answer_question`, review the answer and update affected sections with `update_scope_section` before approval. The tool removes the answered question and saves a draft; it does not infer revised requirements, estimates, assumptions or next steps.

### Review after an answer

`answer_question` records evidence and removes the answered question. Its `reviewRequired` response lists sections to review, including the summary: no other section is automatically rewritten. Update affected sections using the current brief version, then read the entire document back to look for contradictions. The checklist is guidance, not a semantic validator. A valid source quote, zero pending questions or successful tool calls do not prove that the scope is consistent, complete or correctly estimated. The professional must review the content before approval.

## Quickstart: a full project

1. Call `create_project` with a project name and optional `client_name`. Use the returned `projectId` as `project_id` in the following calls.
2. Call `add_client_input` with each client message verbatim and leave `analyze` off for host-led drafting. Use `get_conversation` to find the message IDs for source citations.
3. Read `get_scope_document` for the current `briefVersion`. Write the summary, requirements, questions, risks, scope lists, acceptance criteria, estimates and next steps with `update_scope_section`, one section at a time. Each write takes the latest `briefVersion` as `expected_version` and returns the next one. Cite exact quotes in requirements.
4. Read `list_pending_questions` with `blocking_only: true`. If the client has answered one, record the answer verbatim with `answer_question`, using the `briefVersion` from the question list. Review and update any affected sections; an answer does not update requirements or estimates by itself.
5. Read back `get_scope_document` and `get_project` to review the scope and current document version. After the professional confirms the scope is ready, call `approve_scope` with that `document_version`, then `export_document` to get a signed link. Share the link yourself after reviewing the export.
6. Use `save_quote` with `from_estimates: true` (or explicit `lines`) and the professional's own `rate_card` if none is set. Review with `get_quote`, download with `export_quote`, and use `decide_quote` only after the client answers. Client change requests go to `log_change_request`, before or after approval.

The hosted Cloudflare Worker supports host-led drafting. It does not run the optional background analysis loop; leave `analyze` and `reanalyze` off there. That loop is available only on a Nest API deployment configured with the optional provider keys.

## Error codes

Domain failures return a tool result with `isError: true` and a stable code. Common ones:

| Code                                        | Meaning                                                     | What to do                                                                                       |
| ------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `PROJECT_NOT_FOUND`                         | Wrong or unknown `project_id`                               | Find it with `list_projects`                                                                     |
| `PROJECT_LOCKED`                            | Project is approved/archived and read-only                  | Reopen is not supported; create a change request with `log_change_request`                       |
| `VERSION_CONFLICT`                          | `expected_version` is stale                                 | Re-read (`get_scope_document` / `list_pending_questions`) and retry with the new `brief_version` |
| `EMPTY_INPUT`                               | `add_client_input` without text or images                   | Pass text, `image_urls` or both                                                                  |
| `INVALID_IMAGE_URL` / `IMAGE_FETCH_FAILED`  | Image URL rejected by the SSRF guards or unreachable        | Use public https image URLs under 10 MB                                                          |
| `INVALID_REQUIREMENT_SOURCE`                | `source` is not an exact quote of `sourceMessageId`         | Copy the quote verbatim from `get_conversation`                                                  |
| `INVALID_SECTION_VALUE`                     | Section value has the wrong shape                           | Check the shape list in the `update_scope_section` schema                                        |
| `ESTIMATE_BLOCKED`                          | Approval blocked by open questions or unmitigated red risks | Answer blocking questions; add mitigations                                                       |
| `MANUAL_EDITS_REVIEW_REQUIRED`              | Carried-forward manual terms not confirmed                  | Review, then approve with `manual_edits_reviewed: true`                                          |
| `QUOTE_NOT_FOUND`                           | No quote exists for the project                             | Create one with `save_quote`                                                                     |
| `QUOTE_NOT_DRAFT` / `QUOTE_NOT_SENDABLE`    | Quote is in the wrong status for the change                 | Only drafts change; only draft/sent quotes can be decided                                        |
| `INVALID_QUOTE_LINE` / `INVALID_MILESTONES` | Quote lines or milestones failed validation                 | The message names the exact problem                                                              |
| `RATE_CARD_REQUIRED`                        | No rate card available                                      | Pass `rate_card` in `save_quote`                                                                 |
| `INVALID_CURSOR`                            | Pagination cursor no longer valid                           | Restart the traversal without a cursor                                                           |
| `INVALID_API_KEY`                           | Bearer key/token missing, revoked or malformed              | Provision a key with `mcp:keys create` or re-authorize the connector                             |

## Authentication

**Anonymous use (no key).** A request with no `Authorization` header is served as an anonymous session: the server gives it a throwaway workspace that holds up to 5 projects and is deleted, with its projects, 24 hours after first use. The workspace is tied to the `Mcp-Session-Id` header the server returns on `initialize` (clients that echo it keep their workspace; otherwise it falls back to IP + user agent). Anonymous traffic has a lower rate limit (`MCP_ANON_RATE_LIMIT_PER_MINUTE`, default 30 per minute per IP) and a cap on new sessions per IP and per hour. Exports of anonymous projects are signed links like any other and expire the same way. For persistent projects, use a token as below. Limitation: API keys and OAuth tokens are not isolated from each other; every key on an installation sees every non-anonymous project. Only anonymous sessions are isolated (from each other and from keyed projects). Do not store sensitive data on an instance whose keys you do not control. A bearer token that is present but invalid is always rejected with 401; there is no silent fallback to anonymous.

To keep projects, send `Authorization: Bearer <token>`. Two token types are accepted:

- **API key** (`sp_live_…`) — for agents, SDKs, Claude Code, Claude connectors with request headers, the OpenAI Responses API, etc.
- **OAuth 2.1 access token** (`sp_at_…`) — for hosts that only support OAuth (ChatGPT). The server is its own authorization server: dynamic client registration (`/register`), PKCE (`S256`) authorization code flow (`/authorize` → consent page → `/token`), refresh-token rotation and revocation (`/revoke`). Discovery: `/.well-known/oauth-protected-resource/api/mcp` and `/.well-known/oauth-authorization-server`. On the consent page the professional pastes an API key; the OAuth grant is bound to that key, so revoking the key cuts every connector that used it.

Manage API keys from a trusted server shell. This local CLI provisions the professional role; it is not a public registration endpoint. Knowing an email does not grant this role. API keys and OAuth still authenticate every MCP request. To remove a professional's access, revoke their keys or change their role in the installation; removing an environment entry is no longer an access-control mechanism:

```bash
pnpm --filter @scopeprofit/api run build
pnpm --filter @scopeprofit/api run mcp:keys create --email you@example.com --label chatgpt
pnpm --filter @scopeprofit/api run mcp:keys list
pnpm --filter @scopeprofit/api run mcp:keys revoke <key-id>
SCOPEPROFIT_AI_KEY=<gemini-key> pnpm --filter @scopeprofit/api run mcp:keys set-ai-key --email you@example.com
```

Only SHA-256 hashes of keys and tokens are stored.

## Connecting clients

Replace `https://api.example.com` with your `PUBLIC_API_URL`.

### ChatGPT (custom MCP plugin)

ScopeProfit already exposes its 20 tools over Streamable HTTP with OAuth. It does not need a second MCP implementation or a paid backend AI key when ChatGPT drafts sections itself. A custom connection is not a public app-directory listing.

OpenAI's current [connection guide](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) lists full custom MCP support on ChatGPT web for Business and Enterprise/Edu, subject to workspace permissions. Business requires an admin/owner; Enterprise/Edu may delegate creation through RBAC. Do not assume every Free/Plus account can add this server. Availability and labels can change; check the linked guide and the intended account.

1. Prepare your own backend with the [self-host guide](self-host-chatgpt.md). Use its public HTTPS MCP URL, for example `https://api.example.com/api/mcp`. Do not paste a local stdio command into ChatGPT.
2. In ChatGPT open **Plugins → + → Add custom MCP server**. Enter a name and the server URL. Use **OAuth**, not unauthenticated access. The current flow does not require enabling Developer Mode first; legacy accounts may show **Apps → Create** instead.
3. Use dynamic client registration (DCR): ScopeProfit exposes `/register`. The ScopeProfit consent page asks for the API key provisioned by the installation operator. Confirm the API hostname before entering it, then allow access. Do not paste the key into a chat.
4. Review the discovered tools and install the plugin. Start a chat, type `@` and select it. First ask it to call `list_projects`; confirm only the intended action.
5. For host-led drafting, explicitly use `add_client_input` with `analyze: false`, then `update_scope_section`. This avoids backend Gemini/gateway calls. Do not request client email delivery unless configured and approved.

OpenAI also documents Secure MCP Tunnel for private/local servers. That is a separate setup, not configured or tested by this repository's HTTPS overlay. Creating this connection, a live OAuth round-trip and directory distribution are separate checks; protocol compatibility alone is not a tested ChatGPT integration.

### Claude (claude.ai / Claude Desktop connectors)

Use **Customize → Connectors → Add custom connector**, with URL `https://api.example.com/api/mcp`. Choose OAuth and automatic registration (DCR) for ScopeProfit. Claude's published-identity/CIMD route is not implemented by this server; DCR is the supported path. Leave the client secret empty for a public client. Verify the ScopeProfit API origin before entering its key in consent, not in a chat.

The current [Claude help guide](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) lists Free, Pro, Max, Team and Enterprise, with one custom connector on Free. Organization permissions still apply. The [authentication guide](https://claude.com/docs/connectors/building/authentication) limits static request-header credentials to a beta available to selected organizations, so do not assume every account can paste a bearer header.

Remote connectors originate from Anthropic's infrastructure, even on Desktop. A localhost-only server is not reachable through this route. Local Desktop stdio configuration below is a different connection method. The existing SDK OAuth tests are not a completed real Claude connection. Test the actual account before claiming it works.

### Claude Code

```bash
claude mcp add --transport http scopeprofit https://api.example.com/api/mcp \
  --header "Authorization: Bearer sp_live_..."
```

### Claude Desktop / Cursor / any stdio host (local)

Runs the tools in-process against your database:

```json
{
  "mcpServers": {
    "scopeprofit": {
      "command": "node",
      "args": ["/path/to/ScopeProfit/apps/api/dist/src/mcp-stdio.js"],
      "env": {
        "DATABASE_URL": "postgresql://...",
        "ENCRYPTION_KEY": "...",
        "STORAGE_ROOT": "/path/to/storage",
        "PUBLIC_API_URL": "https://api.example.com",
        "SCOPEPROFIT_API_KEY": "sp_live_..."
      }
    }
  }
}
```

To use the remote server from a stdio-only host, bridge it: `npx mcp-remote https://api.example.com/api/mcp --header "Authorization: Bearer sp_live_..."`.

### OpenAI Responses API / Agents SDK

```ts
const response = await openai.responses.create({
  model: process.env.OPENAI_MODEL!, // any model that supports remote MCP tools
  tools: [
    {
      type: 'mcp',
      server_label: 'scopeprofit',
      server_url: 'https://api.example.com/api/mcp',
      headers: { Authorization: `Bearer ${process.env.SCOPEPROFIT_API_KEY}` },
      require_approval: 'never',
    },
  ],
  input: 'List my ScopeProfit projects with blocking questions.',
});
```

### Generic MCP client (TypeScript SDK)

```ts
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const client = new Client({ name: 'my-agent', version: '1.0.0' });
await client.connect(
  new StreamableHTTPClientTransport(new URL('https://api.example.com/api/mcp'), {
    requestInit: { headers: { Authorization: `Bearer ${process.env.SCOPEPROFIT_API_KEY}` } },
  }),
);
const { tools } = await client.listTools();
```

### Raw HTTP

```bash
curl -s https://api.example.com/api/mcp \
  -H "Authorization: Bearer sp_live_..." \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

### MCP Inspector

`npx @modelcontextprotocol/inspector` → transport _Streamable HTTP_, URL `https://api.example.com/api/mcp`, header `Authorization: Bearer sp_live_…` (or the stdio command above).

## Deployment requirements

For the API-only Railway recipe, costs, volume permissions and verification boundary, see [Railway MCP deployment](railway-mcp.md).

- The API must be reachable **directly** over HTTPS at `PUBLIC_API_URL` (e.g. `https://api.example.com`). OAuth discovery and endpoints live at the origin root (`/.well-known/*`, `/authorize`, `/token`, `/register`, `/revoke`, `/oauth/consent`), so the API needs its own origin (there is no web app proxying `/api/*` anymore).
- Behind a reverse proxy set `TRUST_PROXY_HOPS` (usually `1`) so rate limits see client IPs.
- `STORAGE_ROOT` must be a persistent volume (uploads and generated PDF/DOCX).
- Optional: `MCP_RATE_LIMIT_PER_MINUTE` (default 120 per IP), `MCP_EXPORT_URL_TTL_MINUTES` (default 60), `DIAGRAM_STYLE` (default `clean`; set `sketch` for hand-drawn pencil-style diagrams in exported PDF/DOCX documents).
- Image URLs are fetched server-side with SSRF guards (public addresses only, https only, ≤3 redirects, ≤10 MB, image content types, re-validated with `sharp`). `MCP_ALLOW_HTTP_IMAGE_URLS` / `MCP_ALLOW_PRIVATE_IMAGE_URLS` exist for local testing only; never enable them in production.

## Approval is separate from delivery

`approve_scope` locks the reviewed document version and returns signed, expiring export links. ScopeProfit never emails or otherwise contacts the client: the professional reviews the exported files, shares the links through their own channels and records the outcome themselves.

## Optional quotation validity

The scope document can include a professional's commercial validity policy without
calculating a price. Use `update_scope_section` with `section: "quoteValidity"` and
`value: {"issuedOn": "2026-10-26", "days": 7}`. The issuance date must be explicit;
exporting the same brief again never starts a new validity period. Seven days is
an example policy, not a default for every professional. Any whole duration from
1 to 3650 days is supported. Set `value: null` to remove the section from an
editable brief.

The section appears in the Markdown, PDF and DOCX scope exports. It explains that
a quotation depends on the professional's availability and project workload;
after expiry it must be quoted again and the price may rise or fall. It never
changes prices automatically or changes an accepted quotation. Existing briefs
without this field keep their current output. Approved, delivered and archived
projects retain the existing edit lock. AI reanalysis preserves the policy set
by the professional instead of inventing or replacing it.

This is a commercial note in the scope document, not a price calculation,
a quotation acceptance workflow, or a change to the legacy v3 quote endpoints.

## Implementation and build

The tools are file-based xmcp modules in `apps/api/src/modules/mcp/tools`. HTTP uses the xmcp NestJS adapter behind the existing bearer/OAuth middleware; stdio runs the same compiled tools after verifying `SCOPEPROFIT_API_KEY`. Domain services and Prisma remain unchanged. `export_document` is marked as a write because it can regenerate and persist a document.

`pnpm --filter @scopeprofit/api run build` runs Prisma generation, xmcp compilation and TypeScript compilation. Keep the generated `apps/api/.xmcp/adapter` directory alongside `dist` when deploying outside Docker. It is a build artifact, not committed source. OAuth grants are bound to the MCP resource URL and require the scope permission. Older tokens without the correct resource need a fresh connector authorization; API keys remain valid. Browser requests with a present invalid Origin are rejected; non-browser clients may omit Origin. HTTP request context is isolated per request; the stdio process binds one authenticated professional for its entire lifetime. Never mount that stdio context in a shared HTTP process.

## Drafts and export files

Updating a section or answering a question saves the brief and a document snapshot in one transaction. The document version still advances, but PDF/DOCX are not rendered while filling sections. `get_scope_document` returns the current Markdown preview without writing export files. Background reanalysis also saves a draft instead of rendering exports.

The first export or download materializes the saved snapshot. A Markdown-only export writes only Markdown; a PDF or DOCX export builds and stores all three formats together. Later exports reuse those files without creating another document version. A failed export leaves the draft intact and can be retried. Historical downloads use their saved snapshot, not the current brief. Approval still validates the selected current version and locks the project.

### Reading long conversations

`get_conversation` bounds each message chunk to 10,000 UTF-16 code units and normally limits a page to 30,000 serialized message characters (a single escaped chunk may be larger). The `limit` argument is a maximum message count, not a guarantee. Every message includes `contentOffset`, `contentLength`, `contentComplete` and `nextContentOffset`.

When `nextContentOffset` is non-null, call `get_conversation` with the same `project_id`, that `message_id`, and `content_offset: nextContentOffset`. Continue until `nextContentOffset` is null. Concatenate chunks in order to recover exact stored text; a preview is not the entire source. Offsets use UTF-16 code units, not bytes or Unicode code points.

Use `nextCursor` as `before_message_id` for older messages. Message-chunk retrieval and older-page retrieval are separate modes and cannot be combined. Chunks do not change the stored source or source-quote validation.

### Stable project traversal

`list_projects` keeps the default newest-activity-first live view. That view can skip an unseen project if concurrent activity moves it above the cursor. For an exhaustive pass across activity updates, set `order: "created"` on every call and carry `nextCursor` as `cursor`, keeping the same filters. Creation order uses immutable creation time plus ID. Projects created after a pass begins need a fresh pass; changing filters or archiving projects can still change membership.

### Answering the question you reviewed

`answer_question` requires `expected_version` from the `briefVersion` returned alongside the pending question. If the brief changed, re-read the questions and confirm the answer still matches the current question before retrying. IDs such as Q1 may be reused when replacing questions; an answer to an earlier meaning must not remove its replacement. Existing clients must include this version argument.

### Manual terms carried into a new brief

Brief edits preserve manual document notes. When those notes are carried to a different brief version, `get_project` and `get_scope_document` expose `manualEditsRequireReview: true`; matching brief versions alone do not mean manual terms are current. Approval returns `MANUAL_EDITS_REVIEW_REQUIRED` until the professional has reviewed all carried-forward terms for the selected document version and explicitly supplies `manual_edits_reviewed: true`. Never infer that confirmation from successful structured updates. A newly saved manual edit is treated as an explicit editor review; export/regeneration alone does not clear this state.

### Reading stored image evidence

Use `get_input_image` with the `fileId` returned by `get_conversation`. It returns native MCP image content, not a public download URL or duplicated base64 text. Images above 2 MB return a labeled JPEG preview scaled to at most 1600 x 1600 pixels. Smaller images retain original stored bytes. Confirm small text and image-derived facts with the client before using confirmed text as a requirement source. A connector must support MCP image content to display it; this is not a claim that a live Claude session has been tested.

### Refresh-token lineage migration decision

New OAuth grants carry one grant ID across rotating access/refresh token pairs. Reusing a refresh token revokes that grant's active tokens. Rotation and replay handling serialize on the grant ID, and token issuance is in the rotation transaction. A replay forces that connector to authorize again. Other grants and API keys remain independent.

The grant-lineage migration (`20261028060000_oauth_grant_lineage`) is merged: every token carries a grant ID. Tokens issued before that migration received separate per-row grant IDs, so a replay on one of them revokes only that token's own grant; connectors authorized before the migration may need to re-authorize to benefit from full lineage. API keys are unaffected.
