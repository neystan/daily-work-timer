import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CdpConnection } from './cdp.mjs';
import { validateOutputRoot } from './options.mjs';
import { reportExitCode } from './report.mjs';

// 保留页面已经加载的完整模块地址，避免省略 Vite 热更新参数后创建第二份 store。
export function resolveLoadedModuleUrl(resources, modulePath, pageUrl) {
  if (!/^\/src\/lib\/(preview-store|appearance)\.ts$/.test(modulePath)) throw new Error('拒绝读取未授权的测试模块。');
  const page = new URL(pageUrl);
  const matches = resources.filter((name) => {
    try {
      const url = new URL(name, page);
      return url.origin === page.origin && url.pathname === modulePath;
    } catch { return false; }
  });
  if (!matches.length) throw new Error(`页面尚未加载应用模块：${modulePath}`);
  return new URL(matches.at(-1), page).href;
}

// 等待条件时同时检查取消与截止时间，保留最后一个有意义的错误。
export async function waitUntil(read, label, { signal, timeoutMs = 12_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    try { const value = await read(); if (value) return value; } catch (error) { last = error; }
    signal?.throwIfAborted();
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error(`等待超时：${label}${last ? `；${last.message}` : ''}`);
}

// 只检查本机 Vite 服务，不启动服务、浏览器或桌面应用。
export async function preflight(options) {
  let response;
  try { response = await fetch(options.url, { redirect: 'error', signal: AbortSignal.timeout(5_000) }); }
  catch (error) { throw new Error(`无法访问 ${options.url}。请先运行 npm run dev，或用 --url 指定现有开发服务。`, { cause: error }); }
  const source = await response.text();
  if (!response.ok || !source.includes('/src/main.ts') || !source.includes('/@vite/client')) {
    throw new Error('目标不是本项目的 Vite 开发入口；这些界面检查需要实际开发模块，不能使用静态发布预览。');
  }
}

// 仅删除本次全新运行目录中的 profile，拒绝链接和其他路径。
export async function removeOwnedProfile(profile, runDirectory) {
  const parent = await realpath(runDirectory);
  if (path.dirname(path.resolve(profile)) !== path.resolve(runDirectory) || path.basename(profile) !== 'profile') {
    throw new Error('浏览器配置目录不属于本次运行，拒绝清理。');
  }
  validateOutputRoot(runDirectory);
  const info = await lstat(profile);
  if (info.isSymbolicLink() || !info.isDirectory() || path.dirname(await realpath(profile)) !== parent) {
    throw new Error('浏览器配置目录发生变化，拒绝清理。');
  }
  await rm(profile, { recursive: true, force: false, maxRetries: 5, retryDelay: 200 });
}

// 连接自己的调试端点，连接建立本身也受取消及短超时控制。
async function connect(endpoint, signal) {
  const socket = new WebSocket(endpoint);
  await new Promise((resolve, reject) => {
    // 成功或失败后统一移除一次性连接监听。
    function finish(error) {
      clearTimeout(timer);
      socket.removeEventListener('open', opened);
      socket.removeEventListener('error', failed);
      signal.removeEventListener('abort', aborted);
      if (error) { socket.close(); reject(error); } else resolve();
    }
    // 打开后才允许发出 CDP 指令。
    function opened() { finish(); }
    // 连接失败不留下挂起的 Promise。
    function failed() { finish(new Error('无法连接本次测试浏览器。')); }
    // 全程取消会立即结束握手等待。
    function aborted() { finish(signal.reason); }
    const timer = setTimeout(() => finish(new Error('测试浏览器连接超时。')), 5_000);
    socket.addEventListener('open', opened, { once: true });
    socket.addEventListener('error', failed, { once: true });
    signal.addEventListener('abort', aborted, { once: true });
    if (signal.aborted) aborted();
  });
  return socket;
}

// 等待已创建的子进程退出，不按名称操作任何其他浏览器。
async function waitForChild(child, milliseconds) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return true;
  return new Promise((resolve) => {
    // 子进程退出后清除等待超时。
    function closed() { clearTimeout(timer); resolve(true); }
    const timer = setTimeout(() => { child.removeListener('close', closed); resolve(false); }, milliseconds);
    child.once('close', closed);
    if (child.exitCode !== null || child.signalCode !== null) { child.removeListener('close', closed); closed(); }
  });
}

// 执行已有界面用例；报告写盘失败也不会跳过自有浏览器与配置目录清理。
export async function runBrowserSuite(options, runScenarios) {
  await preflight(options);
  validateOutputRoot(options.outputRoot);
  await mkdir(options.outputRoot, { recursive: true });
  validateOutputRoot(options.outputRoot);
  const output = await mkdtemp(path.join(options.outputRoot, 'run-'));
  const profile = path.join(output, 'profile');
  const report = { startedAt: new Date().toISOString(), output, url: options.url,
    mode: 'isolated browser frontend preview; no Tauri or native database', checks: [], screenshots: [], browserErrors: [], cleanupErrors: [] };
  const controller = new AbortController();
  const { signal } = controller;
  // 全程超时主动取消正在等待的通信和场景，随后进入清理。
  const timeout = setTimeout(() => controller.abort(new Error(`界面检查超过 ${options.timeoutMs} 毫秒，已停止。`)), options.timeoutMs);
  // 中断只取消本次检查，不直接跳过 finally。
  const interrupt = () => controller.abort(new Error('界面检查已被用户中断。'));
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  let child;
  let client;
  let stderr = '';
  let profileCreated = false;
  try {
    await mkdir(profile);
    profileCreated = true;
    child = spawn(options.browserPath, ['--headless=new', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
      `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', '--window-size=1180,850', 'about:blank'],
    { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let launchError;
    // 启动失败由等待循环带入正式报告，避免未处理 error 直接退出。
    child.once('error', (error) => {
      launchError = error;
      controller.abort(new Error(`测试浏览器无法启动：${error.message}`, { cause: error }));
    });
    // 只保留本次子进程末尾诊断，防止长日志持续占用内存。
    child.stderr?.on('data', (data) => { stderr = (stderr + data.toString()).slice(-8_000); });
    const portInfo = await waitUntil(async () => {
      if (launchError) throw launchError;
      if (child.exitCode !== null) {
        controller.abort(new Error(`测试浏览器提前退出：${child.exitCode}`));
        signal.throwIfAborted();
      }
      const lines = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
      return lines.length >= 2 ? lines : null;
    }, '浏览器启动', { signal, timeoutMs: 15_000 });
    const port = Number(portInfo[0]);
    if (!Number.isInteger(port) || port < 1 || port > 65_535 || !/^\/devtools\/browser\/[\w-]+$/.test(portInfo[1])) throw new Error('测试浏览器调试端点无效。');
    const socket = await connect(`ws://127.0.0.1:${port}${portInfo[1]}`, signal);
    client = new CdpConnection(socket, { signal, onFailure(error) {
      // 空闲时的连接故障同样结束整轮检查并写入失败报告。
      report.transportError = error.stack ?? String(error);
      controller.abort(error);
    }, onEvent(message) {
      // 运行时异常计入整体失败，不只保存在截图旁边。
      if (message.method === 'Runtime.exceptionThrown') report.browserErrors.push(message.params.exceptionDetails);
    } });
    const harness = createHarness(client, controller, options.url, output, report);
    report.browser = await harness.command('Browser.getVersion');
    await runScenarios(harness);
    signal.throwIfAborted();
  } catch (error) { report.fatal = error.stack ?? String(error); }
  finally {
    clearTimeout(timeout);
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
    try {
      client?.beginCleanup();
      if (client?.socket.readyState === 1) {
        try { await client.command('Browser.close', {}, undefined, { timeoutMs: 3_000, cleanup: true }); }
        catch { /* 浏览器正常退出时可能先关闭调试连接，继续核对自有进程。 */ }
      }
      if (!await waitForChild(child, 5_000)) {
        child.kill();
        if (!await waitForChild(child, 5_000)) throw new Error('本次测试浏览器未能退出，未删除其配置目录。');
      }
      if (profileCreated) await removeOwnedProfile(profile, output);
    } catch (error) { report.cleanupErrors.push(error.stack ?? String(error)); }
    finally {
      try { client?.dispose(); } catch (error) { report.cleanupErrors.push(error.stack ?? String(error)); }
    }
    report.finishedAt = new Date().toISOString();
    report.stderr = stderr;
    report.summary = { passed: report.checks.filter((item) => item.passed).length,
      failed: report.checks.filter((item) => !item.passed).length, browserErrors: report.browserErrors.length };
    try { await writeFile(path.join(output, 'results.json'), JSON.stringify(report, null, 2)); }
    catch (error) { report.reportError = error.stack ?? String(error); console.error(`检查报告无法保存：${report.reportError}`); }
  }
  return { exitCode: reportExitCode(report), report };
}

// 构建只操作自有标签和独立预览状态的通用界面检查接口。
function createHarness(client, controller, baseUrl, output, report) {
  const { signal } = controller;
  // 统一透传会话，任何场景均受全程取消控制。
  const command = (...args) => client.command(...args);
  // 执行页面表达式，浏览器异常转换成可失败的测试结果。
  async function evaluate(session, expression) {
    const result = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, session);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  // 测试观察和专用设置操作必须复用应用实际加载的模块实例，不能额外导入裸路径。
  async function evaluateModule(session, modulePath, operation) {
    const resolver = resolveLoadedModuleUrl.toString();
    return evaluate(session, `(async()=>{const resolve=${resolver};const url=resolve(performance.getEntriesByType('resource').map(entry=>entry.name),${JSON.stringify(modulePath)},location.href);const module=await import(url);return (async(module)=>{${operation}})(module);})()`);
  }
  // 动画帧有短定时兜底，后台或尚未导航的标签不会无限挂起。
  async function settle(session) {
    await evaluate(session, 'new Promise(resolve=>{let done=false;const finish=()=>{if(!done){done=true;resolve();}};setTimeout(finish,150);requestAnimationFrame(()=>requestAnimationFrame(finish));})');
  }
  // 每个检查页均先拒绝原生分支，隔离失败直接取消全部用例。
  async function assertPreview(session) {
    try {
      assert.equal(await evaluate(session, "typeof window.__TAURI_INTERNALS__ === 'undefined'"), true, '页面不得含 Tauri 注入');
      assert.equal(await evaluateModule(session, '/src/lib/preview-store.ts', 'return module.nativeBusinessMode;'), false, '页面不得使用原生业务');
    } catch (error) {
      controller.abort(new Error('页面隔离检查失败，已拒绝继续操作任务。', { cause: error }));
      signal.throwIfAborted();
    }
  }
  // 等待可观察的界面状态，短轮询也受全程截止时间约束。
  const waitDOM = (session, expression, label) => waitUntil(() => evaluate(session, expression), label, { signal });
  // 创建新标签并设置视口，始终使用本次连接和同一环回服务。
  async function createPage(url = baseUrl, width = 1180, height = 850) {
    if (new URL(url).origin !== new URL(baseUrl).origin) throw new Error('拒绝创建其他来源的测试页。');
    const { targetId } = await command('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await command('Target.attachToTarget', { targetId, flatten: true });
    await command('Page.enable', {}, sessionId);
    await command('Runtime.enable', {}, sessionId);
    await command('Page.bringToFront', {}, sessionId);
    await viewport(sessionId, width, height);
    await command('Page.navigate', { url }, sessionId);
    await waitDOM(sessionId, 'document.readyState === "complete" && !!document.querySelector("button")', '页面加载');
    await assertPreview(sessionId);
    return sessionId;
  }
  // 调整自有测试标签的 CSS 视口，不操作桌面窗口。
  async function viewport(session, width, height, scale = 1) {
    await command('Page.bringToFront', {}, session);
    await command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false }, session);
    await settle(session);
  }
  // 按钮滚动稳定后再实际点击，避免打开菜单后收到迟到滚动而立即关闭。
  async function click(session, selector) {
    await command('Page.bringToFront', {}, session);
    await evaluate(session, `document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({block:'nearest'})`);
    await settle(session);
    const box = await evaluate(session, `(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el||el.disabled)throw new Error('控件不存在或已禁用');const r=el.getBoundingClientRect();if(!r.width||!r.height)throw new Error('控件不可见');const x=r.x+r.width/2,y=r.y+r.height/2;if(!el.contains(document.elementFromPoint(x,y)))throw new Error('控件被遮挡');return {x,y};})()`);
    await command('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...box }, session);
    await command('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...box }, session);
    await settle(session);
  }
  // 对自有标签当前焦点发送按键，保留真实事件绑定路径。
  async function key(session, name, modifiers = 0) {
    const code = { Escape: 27, Tab: 9, ArrowDown: 40, ArrowUp: 38, Home: 36, End: 35 }[name];
    for (const type of ['keyDown', 'keyUp']) await command('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code, modifiers }, session);
    await settle(session);
  }
  // 通过输入事件修改表单，而非跳过组件绑定直接改业务数据。
  async function fill(session, selector, value) {
    await evaluate(session, `(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)throw new Error('找不到输入框');el.focus();el.select();})()`);
    await command('Input.insertText', { text: value }, session);
  }
  // 读取隔离预览快照；不读取桌面 SQLite 或复用用户浏览器存储。
  async function state(session) {
    await assertPreview(session);
    return evaluateModule(session, '/src/lib/preview-store.ts', 'return module.preview.current();');
  }
  // 只保存自有标签截图，浏览器配置和缓存不作为仓库文件。
  async function screenshot(session, name) {
    if (!/^[a-z0-9-]+$/i.test(name)) throw new Error('截图名称只允许字母、数字和连字符。');
    await settle(session);
    const { data } = await command('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false }, session);
    const file = path.join(output, `${name}.png`);
    await writeFile(file, Buffer.from(data, 'base64'));
    report.screenshots.push(file);
  }
  // 按可见导航文字切换，找不到目标时明确失败。
  async function navigate(session, text) {
    const index = await evaluate(session, `[...document.querySelectorAll('.daily-nav button')].findIndex(button=>button.textContent.trim()===${JSON.stringify(text)})`);
    assert.ok(index >= 0, `导航存在：${text}`);
    await click(session, `.daily-nav button:nth-child(${index + 1})`);
  }
  // 单项失败继续收集结果，全程取消和隔离失败由外层直接结束。
  async function check(name, run) {
    signal.throwIfAborted();
    const started = Date.now();
    try { const details = await run(); report.checks.push({ name, passed: true, durationMs: Date.now() - started, details }); }
    catch (error) { report.checks.push({ name, passed: false, durationMs: Date.now() - started, error: error.stack ?? String(error) }); }
    console.log(`${report.checks.at(-1).passed ? 'PASS' : 'FAIL'} ${name}`);
    signal.throwIfAborted();
  }
  // 幂等展开任务栏，便于各个既有用例独立找到入口。
  async function expandSidebar(session) {
    if (await evaluate(session, 'document.querySelector(".sidebar-toggle")?.getAttribute("aria-expanded") === "false"')) await click(session, '.sidebar-toggle');
    await waitDOM(session, '!document.querySelector(".sidebar-scroll").hidden', '侧栏展开');
    await waitDOM(session, '[...document.querySelectorAll(".task-sidebar,.focus-timer-face")].every(element=>element.getAnimations().every(animation=>animation.playState!=="running"))', '侧栏布局过渡完成');
  }
  return { baseUrl, command, evaluate, evaluateModule, createPage, viewport, click, key, fill, state, waitDOM, screenshot, navigate, check, expandSidebar,
    waitUntil: (read, label, timeoutMs) => waitUntil(read, label, { signal, timeoutMs }) };
}
