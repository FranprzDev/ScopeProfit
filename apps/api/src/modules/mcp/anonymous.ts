import { createHash, randomBytes } from 'node:crypto';
import type { User } from '@prisma/client';
import { fail, isAnonymousUser } from '../../security';
import type { PrismaService } from '../../prisma.service';

/**
 * Anonymous MCP access: no API key needed. Each client session gets its own throwaway
 * professional user (email `anon.<ip hash>.<session id>@anon.scopeprofit.invalid`) that owns
 * its projects and is deleted together with them after ANON_TTL_MS. Nothing is created until
 * the first tool call, so initialize/tools/list never touch the database. An optional API key
 * still gives a persistent account.
 */
export const ANON_DOMAIN = 'anon.scopeprofit.invalid';
export const ANON_TTL_MS = 24 * 60 * 60_000;
export const ANON_MAX_PROJECTS = 5;
export const ANON_MAX_NEW_USERS_PER_IP_HOUR = 10;
export const ANON_MAX_NEW_USERS_PER_HOUR = 300;
export const SESSION_HEADER = 'mcp-session-id';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');

export const newSessionId = () => randomBytes(16).toString('hex');

/** Accepts only ids this server issued (32 hex chars); anything else falls back to IP + UA. */
export function sessionIdFrom(header: string | null | undefined): string | undefined {
  return header && /^[a-f0-9]{32}$/.test(header) ? header : undefined;
}

export const anonymousEmail = (ip: string, sessionId: string) =>
  `anon.${sha(ip).slice(0, 10)}.${sessionId}@${ANON_DOMAIN}`;

export { isAnonymousUser };

/** Placeholder passed to the tool context; the real user is created lazily on first tool call. */
export const ANONYMOUS_PLACEHOLDER = {
  id: 'anonymous',
  email: null,
  telegramId: null,
  role: 'client',
  encryptedApiKey: null,
  createdAt: new Date(0),
} as unknown as User;

export type AnonymousStorage = { remove(path: string): Promise<unknown> };

async function storedPaths(db: PrismaService, projectIds: string[]): Promise<string[]> {
  if (!projectIds.length) return [];
  const [files, versions] = await Promise.all([
    db.file.findMany({ where: { projectId: { in: projectIds } }, select: { path: true } }),
    db.documentVersion.findMany({
      where: { document: { projectId: { in: projectIds } } },
      select: { artifacts: true },
    }),
  ]);
  const paths = new Set(files.map((file) => file.path));
  for (const version of versions) {
    if (
      !version.artifacts ||
      typeof version.artifacts !== 'object' ||
      Array.isArray(version.artifacts)
    )
      continue;
    for (const artifact of Object.values(version.artifacts as Record<string, unknown>)) {
      const path = (artifact as { path?: unknown } | null)?.path;
      if (typeof path === 'string' && path) paths.add(path);
    }
  }
  return [...paths];
}

/** Deletes expired anonymous users with everything they own. Never throws. */
export async function purgeExpiredAnonymous(
  db: PrismaService,
  now = Date.now(),
  storage?: AnonymousStorage,
) {
  const where = {
    email: { endsWith: `@${ANON_DOMAIN}` },
    createdAt: { lt: new Date(now - ANON_TTL_MS) },
  };
  try {
    const ids = (await db.user.findMany({ where, select: { id: true }, take: 200 })).map(
      (u) => u.id,
    );
    if (!ids.length) return 0;
    const projectIds = (
      await db.project.findMany({ where: { ownerId: { in: ids } }, select: { id: true } })
    ).map((project) => project.id);
    const paths = storage ? await storedPaths(db, projectIds) : [];
    if (projectIds.length)
      await db.auditEvent.deleteMany({ where: { projectId: { in: projectIds } } });
    await db.rateCard.deleteMany({ where: { ownerId: { in: ids } } });
    await db.project.deleteMany({ where: { ownerId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    if (storage) await Promise.allSettled(paths.map((path) => storage.remove(path)));
    return ids.length;
  } catch {
    return 0;
  }
}

export interface AnonymousRequest {
  ip: string;
  userAgent: string;
  sessionId?: string;
  tool?: string;
}

/** Finds or creates the throwaway user for this session, enforcing anti-abuse limits. */
export async function resolveAnonymousUser(
  db: PrismaService,
  req: AnonymousRequest,
  now = Date.now(),
  storage?: AnonymousStorage,
): Promise<User> {
  const sessionId = req.sessionId ?? sha(`${req.ip}|${req.userAgent}`).slice(0, 32);
  const email = anonymousEmail(req.ip, sessionId);
  if (Math.random() < 0.05) await purgeExpiredAnonymous(db, now, storage);
  let user = await db.user.findUnique({ where: { email } });
  if (user && now - user.createdAt.getTime() > ANON_TTL_MS) {
    await purgeExpiredAnonymous(db, now, storage);
    user = await db.user.findUnique({ where: { email } });
  }
  if (!user) {
    const since = new Date(now - 60 * 60_000);
    const [fromIp, total] = await Promise.all([
      db.user.count({
        where: {
          email: { startsWith: email.slice(0, email.indexOf('.', 5) + 1) },
          createdAt: { gte: since },
        },
      }),
      db.user.count({
        where: { email: { endsWith: `@${ANON_DOMAIN}` }, createdAt: { gte: since } },
      }),
    ]);
    if (fromIp >= ANON_MAX_NEW_USERS_PER_IP_HOUR || total >= ANON_MAX_NEW_USERS_PER_HOUR)
      fail(
        'ANONYMOUS_LIMIT',
        429,
        'Too many anonymous sessions from this network; retry later or use an API key',
      );
    user = await db.user.create({ data: { email, role: 'professional' } });
  }
  if (req.tool === 'create_project') {
    const owned = await db.project.count({ where: { ownerId: user.id } });
    if (owned >= ANON_MAX_PROJECTS)
      fail(
        'ANONYMOUS_PROJECT_LIMIT',
        429,
        `Anonymous sessions can hold ${ANON_MAX_PROJECTS} projects; use an API key to keep more`,
      );
  }
  return user;
}
