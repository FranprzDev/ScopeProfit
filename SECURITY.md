# Security Policy

ScopeProfit handles API keys, OAuth grants, client project data and signed export links. We take reports seriously and ask that you disclose them privately so a fix can ship before details become public.

## Supported versions

Only the latest commit on `main` (and the commit currently deployed to the hosted instance) receives security fixes. Older commits and forks are not supported.

## Reporting a vulnerability

Use GitHub private vulnerability reporting: open the repository Security tab and choose **Report a vulnerability** (https://github.com/FranprzDev/ScopeProfit/security/advisories/new). Please do not open a public issue for an undisclosed vulnerability.

Include in the report:

- the affected endpoint, MCP tool or component and the commit or date you tested;
- reproduction steps, the actual impact and any proof of concept you consider safe to share;
- whether the issue affects the self-hosted API, the `apps/mcp-worker` Cloudflare Worker, the OAuth flow or the export links.

Do not include real API keys, OAuth tokens, signed export links, client text, person's data or other secrets. Rotate any credential that was exposed while testing. If private reporting is unavailable, contact the maintainer through the repository owner profile without publishing exploit details.

## Scope and safe testing

In scope:

- authentication and authorization of the MCP endpoint, API keys, OAuth 2.1 flows (dynamic client registration, PKCE, consent, refresh-token replay) and the stdio entrypoint;
- signed export links: signature, expiry, artifact and project binding;
- SSRF protections for image URLs accepted by `add_client_input` (scheme, credentials, redirects, private and loopback destinations, response size limits);
- anonymous throwaway workspaces: isolation between sessions and from keyed projects, expiry and cleanup;
- leakage of secrets, personal data or stored files through error responses, logs or storage.

Out of scope or documented product behavior:

- testing against the hosted instance, another person's deployment or an account you do not own. Run the project locally on your own database and keys;
- sharing projects between authorized professionals on one installation is documented behavior (see `docs/mcp.md`); only anonymous workspaces are isolated per session;
- denial of service through expected rate limits, missing hardening without a practical attack path, or social engineering;
- third-party services and provider configuration (Cloudflare, Neon, Railway, AI providers, MCP host applications).

No paid provider calls or production scanning are needed to demonstrate a report; local repro steps are preferred.

## What happens next

The maintainer reviews each private report, confirms the impact and prepares a fix. Fixes are published with minimal detail until an upgrade is available. ScopeProfit does not run a paid bug bounty program.
