import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { CdpConnection } from './lib/cdp.mjs';
import { reportExitCode } from './lib/report.mjs';
import { preflight, removeOwnedProfile, resolveLoadedModuleUrl, waitUntil } from './lib/runtime.mjs';

// 热更新后的真实模块地址包含版本参数，读取裸路径会错误创建另一份独立状态。
test('模块解析保留已加载的Vite参数并选择当前实例', () => {
  const base = 'http://127.0.0.1:5174/';
  const resources = [
    `${base}src/lib/preview-store.ts?t=100`,
    `${base}src/lib/appearance.ts?t=101`,
    `${base}src/lib/preview-store.ts?t=200`,
    'http://127.0.0.1:5173/src/lib/preview-store.ts?t=300',
  ];
  assert.equal(resolveLoadedModuleUrl(resources, '/src/lib/preview-store.ts', base), `${base}src/lib/preview-store.ts?t=200`);
  assert.equal(resolveLoadedModuleUrl(resources, '/src/lib/appearance.ts', base), `${base}src/lib/appearance.ts?t=101`);
  assert.equal(resolveLoadedModuleUrl([`${base}src/lib/preview-store.ts`], '/src/lib/preview-store.ts', base), `${base}src/lib/preview-store.ts`);
  assert.throws(() => resolveLoadedModuleUrl([], '/src/lib/preview-store.ts', base), /尚未加载/);
  assert.throws(() => resolveLoadedModuleUrl(resources, '/src/lib/native.ts', base), /未授权/);
});

// 内存连接只回放协议消息，不启动浏览器或访问任何应用页面。
class SocketStub extends EventTarget {
  // 记录已发送的请求，便于模拟迟到响应和断开连接。
  constructor() { super(); this.readyState = 1; this.sent = []; }
  // 保存原始请求以检查会话和参数透传。
  send(message) { this.sent.push(JSON.parse(message)); }
  // 只关闭本桩并发送标准关闭事件。
  close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
  // 使用与 WebSocket 相同的 MessageEvent 分发返回值。
  reply(message) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) })); }
}

test('CDP按请求与会话分发，协议错误不会当作成功', async () => {
  const socket = new SocketStub();
  const client = new CdpConnection(socket);
  const result = client.command('Runtime.evaluate', { expression: '1' }, 'owned-tab');
  assert.deepEqual(socket.sent[0], { id: 1, method: 'Runtime.evaluate', params: { expression: '1' }, sessionId: 'owned-tab' });
  socket.reply({ id: 1, result: { value: 1 } });
  assert.deepEqual(await result, { value: 1 });
  const rejected = assert.rejects(client.command('Bad.command'), /bad command/);
  socket.reply({ id: 2, error: { message: 'bad command' } });
  await rejected;
  client.dispose();
});

test('CDP超时删除等待者，迟到响应不改变失败结果', async () => {
  const socket = new SocketStub();
  const client = new CdpConnection(socket, { timeoutMs: 10 });
  await assert.rejects(client.command('Never.reply'), /超时/);
  assert.equal(client.pending.size, 0);
  socket.reply({ id: 1, result: { late: true } });
  assert.equal(client.pending.size, 0);
  client.dispose();
});

test('连接断开和全程取消立即拒绝请求，取消后不再发送操作', async () => {
  const socket = new SocketStub();
  const controller = new AbortController();
  const client = new CdpConnection(socket, { signal: controller.signal });
  const disconnected = assert.rejects(client.command('Pending'), /关闭/);
  socket.close(); await disconnected;
  client.dispose();
  const next = new SocketStub();
  const nextClient = new CdpConnection(next, { signal: controller.signal });
  const aborted = assert.rejects(nextClient.command('Pending'), /整轮取消/);
  controller.abort(new Error('整轮取消')); await aborted;
  await assert.rejects(nextClient.command('Do.not.send'), /整轮取消/);
  assert.equal(next.sent.length, 1);
  const closing = nextClient.command('Browser.close', {}, undefined, { cleanup: true });
  next.reply({ id: 2, result: {} }); await closing;
  nextClient.dispose();
});

test('没有等待请求时的通信故障仍是永久失败，正常清理关闭不误报', async () => {
  const socket = new SocketStub();
  const failures = [];
  const client = new CdpConnection(socket, { onFailure: (error) => failures.push(error) });
  socket.dispatchEvent(new Event('error'));
  await assert.rejects(client.command('Must.not.send'), /通信失败/);
  assert.equal(socket.sent.length, 0);
  assert.equal(failures.length, 1);
  client.dispose();
  const malformed = new SocketStub();
  const next = new CdpConnection(malformed, { onFailure: (error) => failures.push(error) });
  malformed.dispatchEvent(new MessageEvent('message', { data: '{invalid' }));
  await assert.rejects(next.command('Must.not.send'), /无效/);
  assert.equal(failures.length, 2);
  next.dispose();
  const closing = new SocketStub();
  const last = new CdpConnection(closing, { onFailure: (error) => failures.push(error) });
  last.beginCleanup(); closing.close();
  assert.equal(failures.length, 2);
  last.dispose();
});

test('报告中任意断言、运行时、清理、写盘错误或少跑用例均返回失败', () => {
  const report = { checks: Array.from({ length: 12 }, () => ({ passed: true })), browserErrors: [], cleanupErrors: [] };
  assert.equal(reportExitCode(report), 0);
  for (const patch of [{ fatal: 'failed' }, { reportError: 'disk' }, { transportError: 'socket error' }, { browserErrors: ['exception'] }, { cleanupErrors: ['locked profile'] },
    { checks: report.checks.slice(1) }, { checks: [...report.checks.slice(1), { passed: false }] }]) {
    assert.equal(reportExitCode({ ...report, ...patch }), 1);
  }
});

test('条件等待能报告最终错误，也能在取消后停止重试', async () => {
  await assert.rejects(waitUntil(() => { throw new Error('缺少控件'); }, '控件', { timeoutMs: 1 }), /缺少控件/);
  const controller = new AbortController(); controller.abort(new Error('停止等待'));
  let calls = 0;
  await assert.rejects(waitUntil(() => { calls++; }, '取消', { signal: controller.signal }), /停止等待/);
  assert.equal(calls, 0);
});

test('入口检查只读取HTTP夹具，拒绝静态页面和重定向', async () => {
  // 自有临时 HTTP 服务仅返回文字，浏览器和计时器均不会启动。
  const server = createServer((request, response) => {
    if (request.url === '/redirect') { response.writeHead(302, { Location: '/vite' }); response.end(); }
    else response.end(request.url === '/vite' ? '<script src="/@vite/client"></script><script src="/src/main.ts"></script>' : 'static page');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await preflight({ url: `${base}/vite` });
    await assert.rejects(preflight({ url: base }), /不是本项目/);
    await assert.rejects(preflight({ url: `${base}/redirect` }), /无法访问/);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('清理只删除本次profile，保留报告和其他目录', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'daily-ui-tools-'));
  const profile = path.join(directory, 'profile');
  const foreign = path.join(directory, 'keep');
  try {
    await mkdir(profile); await mkdir(foreign);
    await writeFile(path.join(profile, 'temporary'), 'temporary');
    await writeFile(path.join(directory, 'results.json'), '{}');
    await assert.rejects(removeOwnedProfile(foreign, directory), /不属于/);
    await removeOwnedProfile(profile, directory);
    await assert.rejects(lstat(profile), { code: 'ENOENT' });
    assert.equal(await readFile(path.join(directory, 'results.json'), 'utf8'), '{}');
    assert.equal((await lstat(foreign)).isDirectory(), true);
  } finally {
    // 递归删除前核对唯一临时夹具的绝对父目录和名称。
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(tmpdir()));
    assert.ok(path.basename(directory).startsWith('daily-ui-tools-'));
    await rm(directory, { recursive: true, force: true });
  }
});
