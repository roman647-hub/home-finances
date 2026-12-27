import { spawnSync } from 'node:child_process';
if (!process.env.npm_execpath) throw new Error('Запустите через npm run build:share');
// Diagnostic phase B build, never an upload/deploy. Default build stays phase A.
const result = spawnSync(process.execPath, [process.env.npm_execpath, 'run', 'build'], {
  stdio: 'inherit', env: { ...process.env, PWA_SHARE_TARGET: 'enabled' },
});
process.exit(result.status ?? 1);
