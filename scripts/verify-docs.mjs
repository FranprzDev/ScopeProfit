import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const errors = [];
const read = (path) => readFileSync(join(root, path), 'utf8');

const requiredFiles = [
  'README.md',
  'LICENSE',
  'CODE_OF_CONDUCT.md',
  'CONTRIBUTING.md',
  'SECURITY.md',
  'AGENTS.md',
  '.env.example',
];
for (const file of requiredFiles)
  if (!existsSync(join(root, file))) errors.push(`${file}: missing`);

const packageScripts = new Map();
for (const manifest of [
  'package.json',
  'apps/api/package.json',
  'apps/landing/package.json',
  'apps/mcp-worker/package.json',
  'packages/contracts/package.json',
]) {
  const pkg = JSON.parse(read(manifest));
  packageScripts.set(pkg.name, new Set(Object.keys(pkg.scripts ?? {})));
}
const rootScripts = packageScripts.get(JSON.parse(read('package.json')).name);

const docs = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md'].filter((file) =>
  existsSync(join(root, file)),
);

if (existsSync(join(root, 'README.md'))) {
  const readme = read('README.md');
  for (const file of ['CONTRIBUTING.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md'])
    if (existsSync(join(root, file)) && !readme.includes(file))
      errors.push(`README.md: missing link to ${file}`);
}

for (const doc of docs) {
  const text = read(doc);
  const dir = dirname(doc);
  for (const match of text.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
    const rawTarget = match[1].trim().split(/\s+/)[0];
    if (!rawTarget || /^(https?:|mailto:|#)/.test(rawTarget)) continue;
    const target = rawTarget.split('#')[0];
    if (!target) continue;
    if (!existsSync(resolve(root, dir, target)))
      errors.push(`${doc}: broken relative link ${rawTarget}`);
  }
  for (const match of text.matchAll(/pnpm(?:\s+--filter\s+(\S+))?\s+run\s+([a-zA-Z0-9:_-]+)/g)) {
    const filter = match[1];
    const script = match[2];
    const scripts = filter ? packageScripts.get(filter) : rootScripts;
    if (!scripts) {
      errors.push(`${doc}: unknown workspace package in "${match[0]}"`);
      continue;
    }
    if (!scripts.has(script)) errors.push(`${doc}: unknown script "${script}" in "${match[0]}"`);
  }
}

if (errors.length) {
  process.stderr.write(
    `Documentation check failed:\n${errors.map((line) => `- ${line}`).join('\n')}\n`,
  );
  process.exit(1);
}
process.stdout.write('Documentation check passed.\n');
