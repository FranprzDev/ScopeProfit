import { relative } from 'node:path';

const lint = (filter, cwd, files) =>
  `pnpm --filter ${filter} exec eslint --max-warnings=0 --no-warn-ignored ${files
    .map((file) => JSON.stringify(relative(cwd, file)))
    .join(' ')}`;

export default {
  '*.{ts,tsx,mjs,cjs,js,json,md,yml,yaml}': 'prettier --write --ignore-unknown',
  'apps/api/**/*.{ts,mjs}': (files) => lint('@scopeprofit/api', 'apps/api', files),
  'apps/landing/**/*.{ts,tsx,mjs}': (files) => lint('@scopeprofit/landing', 'apps/landing', files),
  'apps/mcp-worker/**/*.{ts,mjs}': (files) =>
    lint('@scopeprofit/mcp-worker', 'apps/mcp-worker', files),
  'packages/contracts/**/*.ts': (files) =>
    lint('@scopeprofit/contracts', 'packages/contracts', files),
};
