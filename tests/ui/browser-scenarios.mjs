import assert from 'node:assert/strict';

// 保留已有十一项实际前端检查，所有操作都由独立浏览器运行器提供。
export async function runBrowserScenarios({ baseUrl, command, createPage, waitDOM, state, evaluate, evaluateModule, expandSidebar, screenshot, viewport, check, click, fill, waitUntil, navigate, key }) {
  const main = await createPage(baseUrl);
  await waitDOM(main, '!!document.querySelector(".focus-timer-toggle")', '主计时器加载');
  let rustId;
  let recordId;

  await check('默认收起侧栏，展开含当前全部任务', async () => {
    const initial = await state(main);
    assert.equal(await evaluate(main, 'document.querySelector(".sidebar-toggle").getAttribute("aria-expanded")'), 'false');
    await expandSidebar(main);
    const titles = await evaluate(main, '[...document.querySelectorAll(".sidebar-task-title")].map((node) => node.textContent.trim())');
    assert.equal(titles.length, initial.tasks.length);
    assert.ok(titles.includes(initial.tasks.find((task) => task.id === initial.activeTaskId || task.id === initial.selectedTaskId)?.title));
    await screenshot(main, 'main-sidebar-light-1180x850');
    await viewport(main, 760, 640);
    await screenshot(main, 'main-sidebar-light-760x640');
    const noHorizontalOverflow = await evaluate(main, 'document.documentElement.scrollWidth <= innerWidth');
    assert.ok(noHorizontalOverflow);
    await viewport(main, 1180, 850);
    return { taskCount: titles.length, noHorizontalOverflow };
  });

  await check('新建Rust演示任务并从侧栏开始后收栏、聚焦主暂停按钮', async () => {
    await expandSidebar(main);
    await click(main, '.sidebar-toolbar .button');
    await waitDOM(main, '!!document.querySelector(".task-editor[open]")', '新建任务弹窗');
    await fill(main, '#task-title', 'Rust 学习');
    await click(main, '.task-editor button[type="submit"]');
    await waitDOM(main, '!document.querySelector(".task-editor[open]")', '新建任务完成');
    const before = await state(main);
    rustId = before.tasks.find((task) => task.title === 'Rust 学习')?.id;
    assert.ok(rustId);
    await click(main, '.sidebar-play[aria-label="开始 Rust 学习"]');
    await waitDOM(main, 'document.querySelector(".sidebar-toggle").getAttribute("aria-expanded") === "false"', '开始后收栏');
    const active = await state(main);
    assert.equal(active.activeTaskId, rustId); assert.equal(active.isRunning, true);
    assert.equal(await evaluate(main, 'document.activeElement?.dataset.focusKey'), 'main-timer-toggle');
    recordId = active.activeRecordId;
    return { rustId, recordId, focus: 'main-timer-toggle' };
  });

  await check('暂停继续保持原记录，完成补足目标并暂停且重复不补', async () => {
    assert.ok(rustId);
    await waitUntil(async () => (await state(main)).tasks.find((task) => task.id === rustId).elapsedSeconds > 0, '运行累积秒数', 5000);
    await click(main, '.focus-timer-toggle');
    let current = await state(main);
    assert.equal(current.isRunning, false); assert.equal(current.activeTaskId, rustId); assert.equal(current.activeRecordId, recordId);
    await click(main, '.focus-timer-toggle');
    current = await state(main);
    assert.equal(current.isRunning, true); assert.equal(current.activeTaskId, rustId); assert.equal(current.activeRecordId, recordId);
    await click(main, '.focus-timer-complete');
    current = await state(main);
    assert.equal(current.tasks.find((task) => task.id === rustId).completed, true);
    assert.equal(current.isRunning, false); assert.equal(current.activeTaskId, rustId); assert.equal(current.activeRecordId, recordId);
    const task = current.tasks.find((item) => item.id === rustId);
    assert.equal(task.elapsedSeconds, task.targetMinutes * 60);
    const credits = current.records.filter((record) => record.source === 'completion' && record.taskId === rustId);
    assert.equal(credits.length, 1);
    await click(main, '.focus-timer-complete');
    assert.equal((await state(main)).records.filter((record) => record.source === 'completion' && record.taskId === rustId).length, 1);
    await click(main, '.focus-timer-toggle');
    assert.equal((await state(main)).isRunning, true);
    await click(main, '.focus-timer-toggle');
    await waitUntil(async () => !(await state(main)).isRunning, '最终暂停');
    assert.equal((await state(main)).isRunning, false);
    return { taskId: rustId, recordId, completionPaused: true, creditSeconds: credits[0].durationSeconds };
  });

  await check('设置浅深色即时切换并在重载后保留', async () => {
    await navigate(main, '设置');
    await waitDOM(main, '!!document.querySelector(".theme-options")', '设置外观控件');
    await click(main, '.theme-options button:nth-child(2)');
    assert.equal(await evaluate(main, 'document.documentElement.dataset.theme'), 'dark');
    await screenshot(main, 'settings-theme-dark-1180x850');
    await click(main, '.theme-options button:nth-child(1)');
    assert.equal(await evaluate(main, 'document.documentElement.dataset.theme'), 'light');
    await click(main, '.theme-options button:nth-child(2)');
    assert.equal(await evaluate(main, 'localStorage.getItem("daily-work-timer.ui.theme.v1")'), 'dark');
    await evaluate(main, 'window.__uiReloadMarker = true');
    await command('Page.reload', {}, main);
    await waitDOM(main, 'window.__uiReloadMarker !== true && document.readyState === "complete" && !!document.querySelector(".focus-timer-toggle")', '重载完成');
    assert.equal(await evaluate(main, 'document.documentElement.dataset.theme'), 'dark');
    return { themeAfterReload: 'dark', savedKey: 'daily-work-timer.ui.theme.v1' };
  });

  await check('深色展开侧栏常用尺寸与最小尺寸', async () => {
    await navigate(main, '计时'); await expandSidebar(main);
    await screenshot(main, 'main-sidebar-dark-1180x850');
    await viewport(main, 760, 640);
    await screenshot(main, 'main-sidebar-dark-760x640');
    const geometry = await evaluate(main, '({width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth,clock:document.querySelector(".flip-clock")?.getBoundingClientRect().toJSON(),primary:document.querySelector(".focus-primary").getBoundingClientRect().toJSON()})');
    assert.ok(geometry.scrollWidth <= 760);
    return geometry;
  });

  await check('底部任务菜单脱离裁剪且Escape只关菜单并恢复焦点', async () => {
    await expandSidebar(main);
    await click(main, '.sidebar-row:last-child .task-menu-trigger');
    await waitDOM(main, '!!document.querySelector(".task-menu-options")', '底部菜单打开');
    const geometry = await evaluate(main, '(() => { const menu=document.querySelector(".task-menu-options"),r=menu.getBoundingClientRect(); window.__qaMenuTrigger=document.querySelector(".sidebar-row:last-child .task-menu-trigger"); return {parent:menu.parentElement.tagName,rect:r.toJSON(),viewport:{width:innerWidth,height:innerHeight},hit:menu.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}; })()');
    assert.equal(geometry.parent, 'BODY'); assert.ok(geometry.hit); assert.ok(geometry.rect.top >= 0 && geometry.rect.bottom <= geometry.viewport.height);
    await screenshot(main, 'menu-bottom-dark-760x640');
    await key(main, 'Escape');
    assert.equal(await evaluate(main, '!!document.querySelector(".task-menu-options")'), false);
    assert.equal(await evaluate(main, 'document.activeElement === window.__qaMenuTrigger'), true);
    assert.equal(await evaluate(main, 'document.querySelector(".sidebar-toggle").getAttribute("aria-expanded")'), 'true');
    return geometry;
  });

  await check('菜单编辑打开弹窗，草稿在主题与窗口CSS尺寸变化时保持同一DOM', async () => {
    await expandSidebar(main);
    await click(main, '.sidebar-row:last-child .task-menu-trigger');
    await click(main, '.task-menu-options button:first-child');
    await waitDOM(main, '!!document.querySelector(".task-editor[open]")', '菜单编辑弹窗');
    await fill(main, '#task-title', '保留未保存草稿 QA');
    await evaluate(main, 'window.__qaEditor=document.querySelector(".task-editor"); window.__qaTitle=document.querySelector("#task-title");');
    const before = await state(main);
    await evaluateModule(main, '/src/lib/appearance.ts', 'module.appearance.setTheme("light");');
    await viewport(main, 1180, 850);
    await evaluateModule(main, '/src/lib/appearance.ts', 'module.appearance.setTheme("dark");');
    const details = await evaluate(main, '({sameDialog:window.__qaEditor===document.querySelector(".task-editor"),sameInput:window.__qaTitle===document.querySelector("#task-title"),value:document.querySelector("#task-title").value,theme:document.documentElement.dataset.theme,open:document.querySelector(".task-editor").open})');
    assert.equal(details.sameDialog, true); assert.equal(details.sameInput, true); assert.equal(details.value, '保留未保存草稿 QA'); assert.equal(details.theme, 'dark');
    assert.deepEqual((await state(main)).tasks, before.tasks);
    await screenshot(main, 'task-editor-dark-1180x850');
    await key(main, 'Escape');
    await waitDOM(main, '!document.querySelector(".task-editor[open]")', '取消草稿');
    return details;
  });

  await check('独立timer.html小窗继承相同隔离上下文深色主题', async () => {
    const timer = await createPage(new URL('timer.html', baseUrl).href, 380, 260);
    await waitDOM(timer, '!!document.querySelector(".timer-widget")', '独立计时小窗');
    assert.equal(await evaluate(timer, 'document.documentElement.dataset.theme'), 'dark');
    assert.equal((await state(timer)).activeTaskId, rustId);
    await screenshot(timer, 'timer-window-dark-380x260');
    return { theme: 'dark', activeTaskId: rustId, viewport: [380, 260] };
  });

  await check('收起侧栏会清理根节点菜单，Escape侧栏返回入口', async () => {
    await navigate(main, '计时'); await expandSidebar(main);
    await click(main, '.sidebar-row:first-child .task-menu-trigger');
    await waitDOM(main, '!!document.querySelector(".task-menu-options")', '菜单打开');
    const before = await state(main);
    await evaluate(main, 'document.querySelector(".sidebar-toggle").click()');
    await waitDOM(main, '!document.querySelector(".task-menu-options")', '收栏清理浮层');
    await expandSidebar(main);
    await key(main, 'Escape');
    assert.equal(await evaluate(main, 'document.activeElement === document.querySelector(".sidebar-toggle")'), true);
    assert.equal(await evaluate(main, 'document.querySelector(".sidebar-scroll").hidden'), true);
    assert.deepEqual(await state(main), before);
    await viewport(main, 1180, 850);
    await screenshot(main, 'main-collapsed-dark-1180x850');
    return { cleanedPortal: true, escapedToToggle: true };
  });

  await check('长标题和125小时格式在最小窗口不挤掉操作与底栏', async () => {
    await expandSidebar(main); await viewport(main, 760, 640);
    const original = (await state(main)).tasks.find((task) => task.id === rustId);
    await evaluateModule(main, '/src/lib/preview-store.ts', `const {preview}=module;const task=preview.current().tasks.find(t=>t.id===${JSON.stringify(rustId)});await preview.saveTask({...task,title:'阅读与整理计算机系统的长任务标题，检查完整操作与时钟布局',note:'保留用户备注并检查主区域的可用空间。',targetMinutes:7500},task.id);`);
    await waitDOM(main, 'document.querySelector(".flip-clock").getAttribute("aria-label").includes("124:") || document.querySelector(".flip-clock").getAttribute("aria-label").includes("125:")', '小时格式');
    const geometry = await evaluate(main, `(() => {const nodes=['.focus-timer-title','.flip-clock','.focus-timer-toggle','.focus-timer-complete','.focus-timer-progress','.focus-footer'];return nodes.map(selector=>({selector,rect:document.querySelector(selector).getBoundingClientRect().toJSON()}));})()`);
    for(const {selector,rect} of geometry) { assert.ok(rect.left>=280 && rect.right<=760,selector); assert.ok(rect.top>=60 && rect.bottom<=640,selector); }
    await screenshot(main,'main-long-clock-dark-760x640');
    await evaluateModule(main, '/src/lib/preview-store.ts', `await module.preview.saveTask(${JSON.stringify(original)},${JSON.stringify(rustId)});`);
    try {
      // 同一已暂停任务临时缩短目标，检查超时圆环；不切换会话或增加学习记录。
      await evaluateModule(main, '/src/lib/preview-store.ts', `await module.preview.saveTask({...${JSON.stringify(original)},targetMinutes:45},${JSON.stringify(rustId)});`);
      await waitDOM(main, '!!document.querySelector(".focus-timer.is-overtime")', '超时圆环');
      const ringProgress = await evaluate(main, 'Number(document.querySelector(".focus-timer-ring-value").getAttribute("stroke-dasharray").split(" ")[0])');
      const expectedProgress = ((original.elapsedSeconds - 2700) % 2700) / 2700 * 100;
      assert.ok(Math.abs(ringProgress - expectedProgress) < .00001, '超时圆环应使用真实已投入时间，相对45分钟目标循环增长');
      await key(main, 'Escape');
      await viewport(main, 1180, 850);
      await screenshot(main, 'main-overtime-dark-1180x850');
      await evaluateModule(main, '/src/lib/appearance.ts', 'module.appearance.setTheme("light");');
      await screenshot(main, 'main-overtime-light-1180x850');
    } finally {
      await evaluateModule(main, '/src/lib/preview-store.ts', `await module.preview.saveTask(${JSON.stringify(original)},${JSON.stringify(rustId)});`);
      await evaluateModule(main, '/src/lib/appearance.ts', 'module.appearance.setTheme("dark");');
    }
    assert.deepEqual((await state(main)).tasks.find((task) => task.id === rustId), original);
    return geometry;
  });

  await check('菜单删除接线与删除全部任务后的空态', async () => {
    await navigate(main, '计时'); await expandSidebar(main);
    const initialCount = (await state(main)).tasks.length;
    for (let index = 0; index < initialCount; index++) {
      await click(main, '.sidebar-row:first-child .task-menu-trigger');
      await click(main, '.task-menu-options button:last-child');
      await waitDOM(main, 'document.querySelector(".confirm-dialog").open', '删除确认');
      await click(main, '.confirm-dialog .dialog-actions .button:last-child');
      await waitDOM(main, '!document.querySelector(".confirm-dialog").open', '删除完成');
      assert.equal((await state(main)).tasks.length, initialCount - index - 1);
    }
    const final = await state(main);
    assert.equal(final.activeTaskId, null); assert.equal(final.isRunning, false);
    assert.equal(await evaluate(main, 'document.querySelector(".work-empty p")?.textContent'), '暂无任务');
    assert.equal(await evaluate(main, '!!document.querySelector(".focus-timer-toggle")'), false);
    await screenshot(main, 'main-empty-dark-1180x850');
    return { deletedThroughUI: initialCount, finalTaskCount: final.tasks.length, activeTaskId: final.activeTaskId };
  });
}
