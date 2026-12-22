/**
 * Demo-only gate: when MCP_TOOL_ALLOWLIST is set (comma-separated tool names), every tools/call
 * outside the list is rejected before dispatch. Unset means no restriction, which is the default.
 */
export function toolAllowlist(): Set<string> | null {
  const raw = process.env.MCP_TOOL_ALLOWLIST?.trim();
  if (!raw) return null;
  const names = raw
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  return names.length ? new Set(names) : null;
}

export const TOOL_NOT_ALLOWED_CODE = 'TOOL_NOT_ALLOWED';

export function blockedByAllowlist(method: string | undefined, tool: string | undefined) {
  const allowed = toolAllowlist();
  return !!allowed && method === 'tools/call' && !allowed.has(tool ?? '');
}
