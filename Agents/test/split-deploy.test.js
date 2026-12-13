import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const script = resolve('deploy/github-deploy.sh').replaceAll('\\', '/');
const workflow = readFileSync('.github/workflows/deploy.yml', 'utf8').replaceAll('\r\n', '\n');
const nginxConfig = readFileSync('deploy/nginx.synconym-split.conf', 'utf8').replaceAll('\r\n', '\n');
const gitPath = process.platform === 'win32' ? spawnSync('where.exe', ['git'], { encoding: 'utf8' }).stdout?.trim().split(/\r?\n/)[0] : null;
const gitBin = gitPath && join(dirname(dirname(gitPath)), 'usr', 'bin');
const candidates = [process.env.BASH_BIN, 'bash', ...(gitBin ? [join(gitBin, 'bash.exe'), join(gitBin, 'sh.exe')] : [])].filter(Boolean);
const shell = candidates.find((candidate) => spawnSync(candidate, ['-c', '[[ -n $BASH_VERSION ]]'], { encoding: 'utf8' }).status === 0);
const shellOptions = { skip: !shell && 'Bash is not installed' };

const workflowScripts = [...workflow.matchAll(/        run: \|\n((?:          .*\n?)*)/g)]
  .map((match) => match[1].split('\n').map((line) => line.replace(/^          /, '')).join('\n'));

function temporary(t) {
  const root = mkdtempSync(join(process.env.PI_SCRATCH_DIR || tmpdir(), 'synconym-deploy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function bash(code, { cwd, env } = {}) {
  const searchPath = process.platform === 'win32' ? `${dirname(shell)};${process.env.PATH}` : process.env.PATH;
  return spawnSync(shell, ['-c', `set -Eeuo pipefail\nsource "$DEPLOY_SCRIPT"\n${process.platform === 'win32' ? 'python3() { python "$@"; }\n' : ''}${code}`], {
    cwd,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, PATH: searchPath, DEPLOY_SCRIPT: script, ...env },
  });
}

test('部署脚本与工作流具有合法 Bash 语法，source 无副作用', shellOptions, () => {
  assert.equal(spawnSync(shell, ['-n', script]).status, 0);
  assert.ok(workflowScripts.length >= 2, 'workflow should define build and deploy shell steps');
  for (const code of workflowScripts) {
    const syntax = spawnSync(shell, ['-n'], { input: code, encoding: 'utf8' });
    assert.equal(syntax.status, 0, syntax.stderr);
  }
  const result = bash('declare -F deploy_release prepare_frontend_bundle switch_current prune_releases rollback_release >/dev/null');
  assert.equal(result.status, 0, result.stderr);
});

test('工作流符合 lumineecs 构建与 rsync 增量发布规范', () => {
  assert.match(workflow, /runs-on:\s*(ubuntu-24\.04|luxor-ubuntu-medium-4c-8g)/);
  assert.match(workflow, /node-version:\s*'?20'?/);
  assert.match(workflow, /npm ci --registry=https:\/\/registry\.npmjs\.org/);
  assert.match(workflow, /npm test/);
  assert.match(workflow, /prepare-frontend\.py public/);
  assert.match(workflow, /frontend-current\/assets\/\$GITHUB_SHA/);
  assert.match(workflow, /npm prune --omit=dev/);
  assert.match(workflow, /rm -rf node_modules\/\.bin/);
  assert.match(workflow, /rsync -rlzc --delete --partial --timeout=60/);
  assert.match(workflow, /\/www\/wwwroot\/synconym\/staging\//);
  assert.match(workflow, /sudo \/usr\/local\/bin\/lumine-deploy synconym \$\{\{\s*github\.sha\s*\}\} syn\.service/);
  assert.match(workflow, /DEPLOY_HOST:\s*\$\{\{\s*secrets\.DEPLOY_HOST\s*\}\}/);
  assert.match(workflow, /DEPLOY_USER:\s*\$\{\{\s*secrets\.DEPLOY_USER\s*\}\}/);
  assert.match(workflow, /DEPLOY_SSH_KEY:\s*\$\{\{\s*secrets\.DEPLOY_SSH_KEY\s*\}\}/);
  assert.match(workflow, /DEPLOY_HOST_KEY:\s*\$\{\{\s*secrets\.DEPLOY_HOST_KEY\s*\}\}/);
  assert.match(workflow, /StrictHostKeyChecking=yes/);
});

test('nginx 分离配置包含 /assets/、no-store、/ws、/healthz 与 X-Forwarded-For', () => {
  assert.match(nginxConfig, /server_name\s+syn\.xlumi\.cn;/);
  assert.match(nginxConfig, /proxy_pass\s+http:\/\/127\.0\.0\.1:3200;/);
  assert.match(nginxConfig, /proxy_pass\s+http:\/\/127\.0\.0\.1:3200\/healthz;/);
  assert.match(nginxConfig, /location\s*=\s*\/ws\s*\{[\s\S]*Upgrade\s+\$http_upgrade[\s\S]*Connection\s+\$connection_upgrade[\s\S]*proxy_read_timeout\s+600s;/);
  assert.match(nginxConfig, /location\s+\/api\/\s*\{[\s\S]*X-Forwarded-For\s+\$proxy_add_x_forwarded_for;/);
  assert.match(nginxConfig, /location\s+\/assets\/\s*\{[\s\S]*frontend-current\/assets\/[\s\S]*Cache-Control\s+"public,\s*immutable";/);
  assert.match(nginxConfig, /location\s*=\s*\/\s*\{[\s\S]*Cache-Control\s+"no-store,\s*no-cache,\s*must-revalidate";/);
  assert.match(nginxConfig, /location\s*=\s*\/index\.html\s*\{[\s\S]*Cache-Control\s+"no-store,\s*no-cache,\s*must-revalidate";/);
});

test('prepare_frontend_bundle 生成 index.html 与版本化 /assets/<sha>/ 目录', shellOptions, (t) => {
  const root = temporary(t);
  const release = join(root, 'release');
  const publicDir = join(release, 'public');
  const target = join(root, 'frontend-current');
  const revision = 'a'.repeat(40);
  mkdirSync(publicDir, { recursive: true });
  writeFileSync(join(publicDir, 'index.html'), '<html lang="zh-CN"><link href="/styles.css"><link href="/selection.css"><script src="/scrollbars.js"></script><script src="/app.js"></script>');
  for (const file of ['app.js', 'scrollbars.js', 'styles.css', 'selection.css', 'icons.svg', 'github-mark.svg', 'render.js']) {
    writeFileSync(join(publicDir, file), `// ${file}\n`);
  }
  const result = bash(`prepare_frontend_bundle "$REL" "$OUT" "$REV"`, {
    env: { REL: release.replaceAll('\\', '/'), OUT: target.replaceAll('\\', '/'), REV: revision },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(join(target, 'index.html'), 'utf8'), new RegExp(`<html lang="zh-CN" data-build="${revision}">`));
  assert.equal(readFileSync(join(target, '.deployed-revision'), 'utf8').trim(), revision);
  assert.equal(existsSync(join(target, 'assets', revision, 'app.js')), true);
  assert.equal(existsSync(join(target, 'assets', revision, 'render.js')), true);
});

test('deploy_release 完成快照、服务重启、健康检查回滚与旧版本保留策略', shellOptions, (t) => {
  const root = temporary(t);
  const base = join(root, 'app');
  const oldRev = 'a'.repeat(40);
  const newRev = 'b'.repeat(40);
  mkdirSync(join(base, 'staging', 'frontend-current'), { recursive: true });
  mkdirSync(join(base, 'releases', oldRev), { recursive: true });
  writeFileSync(join(base, 'staging', 'server.js'), 'ok');
  writeFileSync(join(base, 'staging', 'frontend-current', 'index.html'), '<html lang="zh-CN"></html>');
  symlinkSync(join(base, 'releases', oldRev), join(base, 'current'));

  const mockHarness = `
base=$TEST_BASE
if command -v cygpath >/dev/null; then base=$(cygpath -u "$base"); fi
export SYNCONYM_APP_BASE=$base
export SYNCONYM_KEEP_RELEASES=2
flock() { :; }
switch_current() { echo "$1" > "$base/current-target"; }
service_ctl() { echo "$1" >> "$base/svc-events"; }
curl() {
  if [[ \${FAIL_HEALTH:-0} == 1 ]]; then return 1; fi
  echo '{"status":"ok","db":true}'
}
sleep() { :; }
`;

  // Simulate rollback when health check fails
  const failed = bash(`${mockHarness}
current=$base/current-link
ln -s "$base/releases/${oldRev}" "$current"
readlink() {
  if [[ $1 == -f && $2 == "$current" ]]; then echo "$base/releases/${oldRev}"; else command readlink "$@"; fi
}
deploy_release "${newRev}"
`, { env: { TEST_BASE: base.replaceAll('\\', '/'), FAIL_HEALTH: '1' } });
  assert.notEqual(failed.status, 0);
  assert.equal(basename(readFileSync(join(base, 'current-target'), 'utf8').trim()), oldRev);
  assert.match(readFileSync(join(base, 'svc-events'), 'utf8'), /restart\nrestart/);

  // Simulate successful deployment and pruning old releases
  for (const extra of ['c'.repeat(40), 'd'.repeat(40)]) {
    mkdirSync(join(base, 'releases', extra), { recursive: true });
  }
  const passed = bash(`${mockHarness}
current=$base/current-link2
ln -s "$base/releases/${oldRev}" "$current"
readlink() {
  if [[ $1 == -f && $2 == "$current" ]]; then echo "$base/releases/${oldRev}"; else command readlink "$@"; fi
}
deploy_release "${newRev}"
`, { env: { TEST_BASE: base.replaceAll('\\', '/') } });
  assert.equal(passed.status, 0, passed.stderr);
  assert.equal(existsSync(join(base, 'releases', newRev, '.deployed-revision')), true);
  assert.ok(readdirSync(join(base, 'releases')).length <= 2);
});
