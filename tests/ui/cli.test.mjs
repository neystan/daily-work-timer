import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';

const script = fileURLToPath(new URL('../../scripts/test-ui.mjs', import.meta.url));

// 只调用帮助和确定会被拒绝的参数，不启动浏览器或测试应用。
function runCli(args, environment = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: tmpdir(), env: { ...process.env, ...environment }, encoding: 'utf8', timeout: 5_000, windowsHide: true,
  });
}

test('帮助可以从仓库外运行，不受错误的用户参数环境影响', () => {
  const result = runCli(['--help'], { DAILY_TIMER_UI_URL: 'https://invalid.example', DAILY_TIMER_UI_OUTPUT: path.parse(tmpdir()).root });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /不接 CI/);
  assert.match(result.stdout, /--preflight/);
});

test('非本机URL与未知参数都以非零退出，不进入浏览器启动', () => {
  for (const args of [['--url', 'https://example.com/'], ['--unknown']]) {
    const result = runCli(args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--url|未知参数/);
  }
});

test('显式缺失浏览器以非零退出，不静默改用用户浏览器', () => {
  const missing = path.join(tmpdir(), `daily-ui-no-browser-${process.pid}`, 'missing-browser');
  const result = runCli(['--url', 'http://127.0.0.1:5173/', '--browser', missing]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /不存在或不是文件/);
});
