import assert from 'node:assert/strict';

// 保留已有交互检查，并使用隔离预览数据覆盖统计、小窗和时长修正。
export async function runBrowserScenarios({ baseUrl, command, createPage, waitDOM, state, evaluate, evaluateModule, expandSidebar, screenshot, viewport, check, click, fill, waitUntil, navigate, key }) {
  const main = await createPage(baseUrl);
  await waitDOM(main, '!!document.querySelector(".focus-timer-toggle")', '主计时器加载');
  let rustId;
  let recordId;

  // 按当前主题解析灯色变量，避免把运行灯和柔和圆环绑定为同一种颜色。
  async function assertIndicator(token) {
    const colors = await evaluate(main, `(() => {const dot=document.querySelector('.focus-timer-status');const probe=document.createElement('span');probe.style.color=getComputedStyle(document.documentElement).getPropertyValue(${JSON.stringify(token)}).trim();return {actual:getComputedStyle(dot).backgroundColor,expected:probe.style.color};})()`);
    assert.ok(colors.expected, `指示灯变量存在：${token}`);
    assert.equal(colors.actual, colors.expected);
  }

  // 使用真实鼠标事件驱动指针捕获与拖拽，不直接调用排序业务方法。
  async function pointer(type, point, pressed = false) {
    await command('Input.dispatchMouseEvent', { type, ...point, button: type === 'mouseMoved' ? 'none' : 'left', buttons: pressed ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1 }, main);
  }

  await check('默认收起侧栏，展开含当前全部任务', async () => {
    const initial = await state(main);
    assert.equal(await evaluate(main, 'document.querySelector(".focus-timer-status").textContent.trim()'), '');
    await assertIndicator('--paused-indicator');
    assert.equal(await evaluate(main, '!!document.querySelector(".focus-timer-caption")'), false);
    assert.ok(await evaluate(main, 'parseFloat(getComputedStyle(document.querySelector(".focus-timer-title")).fontSize) > 32'));
    assert.equal(await evaluate(main, 'document.querySelector(".sidebar-toggle").getAttribute("aria-expanded")'), 'false');
    await viewport(main, 1905, 1005);
    const clockBefore = await evaluate(main, 'document.querySelector(".flip-clock").getBoundingClientRect().toJSON()');
    await screenshot(main, 'main-sidebar-closed-wide-1905x1005');
    await expandSidebar(main);
    assert.equal(await evaluate(main, 'document.documentElement.dataset.focusInput'), 'pointer');
    assert.equal(await evaluate(main, 'getComputedStyle(document.activeElement).outlineStyle'), 'none', '鼠标打开侧栏不留下焦点外圈');
    await key(main, 'Tab');
    assert.equal(await evaluate(main, 'document.documentElement.dataset.focusInput'), 'keyboard');
    assert.equal(await evaluate(main, 'getComputedStyle(document.activeElement).outlineStyle'), 'solid', 'Tab导航仍有可见焦点');
    assert.deepEqual(await evaluate(main, 'document.querySelector(".flip-clock").getBoundingClientRect().toJSON()'), clockBefore, '宽屏展开侧栏不移动或缩放计时器');
    await screenshot(main, 'main-sidebar-open-wide-1905x1005');
    await click(main, '.sidebar-toggle');
    assert.deepEqual(await evaluate(main, 'document.querySelector(".flip-clock").getBoundingClientRect().toJSON()'), clockBefore, '宽屏收起侧栏不移动或缩放计时器');
    await viewport(main, 1180, 850);
    await expandSidebar(main);
    const commonClear = await evaluate(main, `(() => {const sidebar=document.querySelector('.task-sidebar').getBoundingClientRect();const face=document.querySelector('.focus-timer-face').getBoundingClientRect();const clock=document.querySelector('.flip-clock').getBoundingClientRect();return {sidebarRight:sidebar.right,faceLeft:face.left,clockLeft:clock.left};})()`);
    assert.ok(commonClear.faceLeft >= commonClear.sidebarRight && commonClear.clockLeft >= commonClear.sidebarRight, '空间不足时右移计时器，圆环和数字不被侧栏遮挡');
    const header = await evaluate(main, `(() => {const row=document.querySelector('.sidebar-row');return {height:row.getBoundingClientRect().height,items:['.sidebar-check input','.sidebar-task-title','.sidebar-meta'].map(selector=>row.querySelector(selector).getBoundingClientRect().toJSON())};})()`);
    assert.ok(header.height <= 96, '任务卡片保持紧凑');
    const centers = header.items.map((rect) => rect.y + rect.height / 2);
    assert.ok(Math.max(...centers) - Math.min(...centers) < 8, '勾选、名称与周期在同一行');
    const titles = await evaluate(main, '[...document.querySelectorAll(".sidebar-task-title")].map((node) => node.textContent.trim())');
    assert.equal(titles.length, initial.tasks.length);
    assert.ok(titles.includes(initial.tasks.find((task) => task.id === initial.activeTaskId || task.id === initial.selectedTaskId)?.title));
    await screenshot(main, 'main-sidebar-light-1180x850');
    await viewport(main, 760, 640);
    await screenshot(main, 'main-sidebar-light-760x640');
    const minimumClear = await evaluate(main, `(() => {const sidebar=document.querySelector('.task-sidebar').getBoundingClientRect();const face=document.querySelector('.focus-timer-face').getBoundingClientRect();const clock=document.querySelector('.flip-clock').getBoundingClientRect();return {sidebarRight:sidebar.right,faceLeft:face.left,clockLeft:clock.left};})()`);
    assert.ok(minimumClear.faceLeft >= minimumClear.sidebarRight && minimumClear.clockLeft >= minimumClear.sidebarRight, '最小窗口中的圆环和数字不被侧栏遮挡');
    const noHorizontalOverflow = await evaluate(main, 'document.documentElement.scrollWidth <= innerWidth');
    assert.ok(noHorizontalOverflow);
    await viewport(main, 1180, 850);
    return { taskCount: titles.length, noHorizontalOverflow, wideClockUnchanged: true, commonClear, minimumClear, cardHeight: header.height };
  });

  await check('新建Rust演示任务并从侧栏开始后收栏、聚焦主暂停按钮', async () => {
    await expandSidebar(main);
    // 先用已经超时的演示任务核对橙灯，暂停后应恢复白灯。
    await click(main, '.sidebar-play[aria-label="开始 英语听力与跟读"]');
    await waitDOM(main, 'document.querySelector(".focus-timer-status").getAttribute("aria-label") === "正在超时计时"', '超时指示灯');
    await assertIndicator('--indicator-overtime');
    await screenshot(main, 'main-running-overtime-light-1180x850');
    await click(main, '.focus-timer-toggle');
    await assertIndicator('--paused-indicator');
    await expandSidebar(main);
    await click(main, '.sidebar-toolbar .button');
    await waitDOM(main, '!!document.querySelector(".task-editor[open]")', '新建任务弹窗');
    assert.equal(await evaluate(main, 'getComputedStyle(document.querySelector("#task-title")).outlineStyle'), 'none', '鼠标打开的输入框不显示外围焦点光圈');
    await click(main, '.task-editor button[type="submit"]');
    await waitDOM(main, 'document.querySelector("#task-title").getAttribute("aria-invalid") === "true"', '空名称保留校验');
    assert.equal(await evaluate(main, `(() => {const input=document.querySelector('#task-title');const probe=document.createElement('span');probe.style.color=getComputedStyle(document.documentElement).getPropertyValue('--danger').trim();return getComputedStyle(input).borderColor===probe.style.color;})()`), true, '移除焦点外圈仍保留输入错误边框');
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
    assert.equal(await evaluate(main, 'document.querySelector(".focus-timer-status").getAttribute("aria-label")'), '正在计时');
    await assertIndicator('--indicator-running');
    const heading = await evaluate(main, `(() => {const lamp=document.querySelector('.focus-timer-status').getBoundingClientRect();const title=document.querySelector('.focus-timer-title').getBoundingClientRect();return {lamp:lamp.toJSON(),title:title.toJSON()};})()`);
    assert.ok(heading.lamp.right <= heading.title.left, '指示灯位于任务名前');
    assert.ok(Math.abs(heading.lamp.y + heading.lamp.height / 2 - heading.title.y - heading.title.height / 2) < 2, '指示灯与名称垂直居中');
    assert.equal(await evaluate(main, 'document.activeElement?.dataset.focusKey'), 'main-timer-toggle');
    assert.equal(await evaluate(main, 'getComputedStyle(document.activeElement).outlineStyle'), 'none', '鼠标开始后的主动聚焦不显示外围焦点光圈');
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
    await expandSidebar(main);
    const reading = current.tasks.find((item) => item.id !== rustId);
    await click(main, `.sidebar-row[data-task-id="${reading.id}"] .sidebar-select`);
    let viewed = await state(main);
    assert.equal(await evaluate(main, 'document.querySelector(".focus-timer-title").textContent.trim()'), reading.title);
    assert.equal(viewed.activeTaskId, rustId); assert.equal(viewed.activeRecordId, recordId); assert.equal(viewed.isRunning, true);
    await expandSidebar(main);
    await click(main, `.sidebar-row[data-task-id="${rustId}"] .sidebar-select`);
    await expandSidebar(main);
    await click(main, `.sidebar-row[data-task-id="${rustId}"] .sidebar-check input`);
    current = await state(main);
    assert.equal(current.tasks.find((task) => task.id === rustId).completed, true);
    assert.equal(current.isRunning, false); assert.equal(current.activeTaskId, rustId); assert.equal(current.activeRecordId, recordId);
    await assertIndicator('--paused-indicator');
    const task = current.tasks.find((item) => item.id === rustId);
    assert.equal(task.elapsedSeconds, task.targetMinutes * 60);
    const credits = current.records.filter((record) => record.source === 'completion' && record.taskId === rustId);
    assert.equal(credits.length, 1);
    await expandSidebar(main);
    await click(main, `.sidebar-row[data-task-id="${rustId}"] .sidebar-check input`);
    const unmarked = await state(main);
    assert.equal(unmarked.tasks.find((item) => item.id === rustId).completed, false);
    assert.equal(unmarked.tasks.find((item) => item.id === rustId).elapsedSeconds, task.elapsedSeconds, '取消完成不扣回补时');
    assert.equal(unmarked.isRunning, false);
    await key(main, 'Escape');
    await click(main, '.focus-timer-complete');
    assert.equal((await state(main)).records.filter((record) => record.source === 'completion' && record.taskId === rustId).length, 1);
    await click(main, '.focus-timer-toggle');
    assert.equal((await state(main)).isRunning, true);
    await click(main, '.focus-timer-toggle');
    await waitUntil(async () => !(await state(main)).isRunning, '最终暂停');
    assert.equal((await state(main)).isRunning, false);
    return { taskId: rustId, recordId, viewPreservedRunningTask: true, sidebarCompletionPaused: true, creditSeconds: credits[0].durationSeconds };
  });

  await check('主区切换外观并保留，设置全宽同行且仅设置可改声音', async () => {
    await navigate(main, '计时');
    await waitDOM(main, '!!document.querySelector(".focus-footer .theme-options")', '主区外观控件');
    assert.equal(await evaluate(main, '!!document.querySelector(".work-sound")'), false);
    const beforeAppearance = await state(main);
    const preferencesBefore = await evaluateModule(main, '/src/lib/preview-store.ts', 'return module.preview.snapshot().preferences;');
    await click(main, '.theme-options button:nth-child(2)');
    assert.equal(await evaluate(main, 'document.documentElement.dataset.theme'), 'dark');
    await screenshot(main, 'main-theme-dark-1180x850');
    await click(main, '.theme-options button:nth-child(1)');
    assert.equal(await evaluate(main, 'document.documentElement.dataset.theme'), 'light');
    await click(main, '.theme-options button:nth-child(2)');
    assert.deepEqual(await state(main), beforeAppearance, '主区切换主题不改变任务或记录');
    assert.deepEqual(await evaluateModule(main, '/src/lib/preview-store.ts', 'return module.preview.snapshot().preferences;'), preferencesBefore, '外观切换不改声音或业务设置');
    assert.equal(await evaluate(main, 'localStorage.getItem("daily-work-timer.ui.theme.v1")'), 'dark');
    await evaluate(main, 'window.__uiReloadMarker = true');
    await command('Page.reload', {}, main);
    await waitDOM(main, 'window.__uiReloadMarker !== true && document.readyState === "complete" && !!document.querySelector(".focus-timer-toggle")', '重载完成');
    assert.equal(await evaluate(main, 'document.documentElement.dataset.theme'), 'dark');

    await navigate(main, '设置');
    await waitDOM(main, '!!document.querySelector("#time-zone-select")', '设置时区控件');
    assert.equal(await evaluate(main, '!!document.querySelector(".settings-view .theme-options")'), false, '设置中移除外观控制');
    assert.equal(await evaluate(main, '!!document.querySelector("#pin-label")'), false, '设置中移除置顶控制');
    assert.equal(await evaluate(main, '!!document.querySelector("#time-zone-search")'), false, '时区不再单独显示搜索输入');
    assert.equal(await evaluate(main, 'document.querySelectorAll(".settings-view button[role=switch]").length'), 1, '仅保留声音开关');
    const settingsBefore = await state(main);
    await click(main, '.settings-view button[role=switch]');
    assert.equal(await evaluateModule(main, '/src/lib/preview-store.ts', 'return module.preview.snapshot().preferences.soundEnabled;'), !preferencesBefore.soundEnabled);
    await click(main, '.settings-view button[role=switch]');
    assert.deepEqual(await evaluateModule(main, '/src/lib/preview-store.ts', 'return module.preview.snapshot().preferences;'), preferencesBefore);
    const zoneBefore = preferencesBefore.timeZone ?? 'system';
    const zoneNext = zoneBefore === 'Asia/Shanghai' ? 'America/New_York' : 'Asia/Shanghai';
    await evaluate(main, `(() => {const select=document.querySelector('#time-zone-select');select.value=${JSON.stringify(zoneNext)};select.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await waitUntil(async () => (await evaluateModule(main, '/src/lib/preview-store.ts', 'return module.preview.snapshot().preferences.timeZone;')) === zoneNext, '时区选择保存');
    assert.deepEqual(await state(main), settingsBefore, '改变时区不改已有任务和记录的时间');
    await evaluate(main, `(() => {const select=document.querySelector('#time-zone-select');select.value=${JSON.stringify(zoneBefore)};select.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await waitUntil(async () => ((await evaluateModule(main, '/src/lib/preview-store.ts', 'return module.preview.snapshot().preferences.timeZone;')) ?? 'system') === zoneBefore, '恢复原时区');
    const layout = await evaluate(main, `(() => {const content=document.querySelector('.daily-content');const style=getComputedStyle(content);const view=document.querySelector('.settings-view').getBoundingClientRect();const row=document.querySelector('.time-zone-row').getBoundingClientRect();const label=document.querySelector('#time-zone-label').getBoundingClientRect();const select=document.querySelector('#time-zone-select').getBoundingClientRect();return {availableWidth:content.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight),view:view.toJSON(),row:row.toJSON(),label:label.toJSON(),select:select.toJSON()};})()`);
    assert.ok(layout.view.width >= layout.availableWidth - 2, '设置页铺满可用内容宽度');
    assert.ok(layout.row.width >= layout.view.width - 2, '时区设置行铺满页面');
    assert.ok(layout.select.left >= layout.label.right && layout.select.right <= layout.row.right, '时区下拉框在名称右侧');
    assert.ok(Math.abs(layout.select.y + layout.select.height / 2 - layout.label.y - layout.label.height / 2) < 3, '时区名称和下拉框保持一行居中');
    assert.deepEqual(await evaluate(main, '[...document.querySelectorAll(".data-section .button")].map(button=>button.textContent.trim())'), ['导出数据', '导入数据']);
    await screenshot(main, 'settings-theme-dark-1180x850');
    await viewport(main, 760, 640);
    assert.ok(await evaluate(main, 'document.documentElement.scrollWidth <= innerWidth && document.querySelector(".daily-content").scrollWidth <= document.querySelector(".daily-content").clientWidth'), '最小设置窗口无横向溢出');
    const narrowZone = await evaluate(main, `(() => {const label=document.querySelector('#time-zone-label').getBoundingClientRect();const select=document.querySelector('#time-zone-select').getBoundingClientRect();return {label:label.toJSON(),select:select.toJSON()};})()`);
    assert.ok(narrowZone.select.left >= narrowZone.label.right && Math.abs(narrowZone.select.y + narrowZone.select.height / 2 - narrowZone.label.y - narrowZone.label.height / 2) < 3, '最小窗口时区仍为一行');
    await screenshot(main, 'settings-theme-dark-760x640');
    await evaluateModule(main, '/src/lib/appearance.ts', 'module.appearance.setTheme("light");');
    await screenshot(main, 'settings-theme-light-760x640');
    await viewport(main, 1180, 850);
    await screenshot(main, 'settings-theme-light-1180x850');
    await evaluateModule(main, '/src/lib/appearance.ts', 'module.appearance.setTheme("dark");');
    await navigate(main, '计时');
    return { themeAfterReload: 'dark', savedKey: 'daily-work-timer.ui.theme.v1', settingsFullWidth: true, timeZoneSingleRow: true, layout, narrowZone };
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

  await check('整张卡片随指针拖动，取消不排序，落下排序且菜单不裁剪', async () => {
    await expandSidebar(main);
    await evaluate(main, 'document.querySelector(".sidebar-scroll").scrollTop=0');
    const beforeDrag = await state(main);
    const order = beforeDrag.tasks.map((task) => task.id);
    const drag = await evaluate(main, `(() => {const rows=[...document.querySelectorAll('.sidebar-row')];const card=rows[0].getBoundingClientRect();const handle=rows[0].querySelector('.sidebar-drag').getBoundingClientRect();const target=rows[2].getBoundingClientRect();return {width:card.width,start:{x:handle.x+handle.width/2,y:handle.y+handle.height/2},end:{x:target.x+target.width/2,y:target.y+target.height/2}};})()`);
    await pointer('mousePressed', drag.start, true);
    const firstPoint = { x: drag.start.x + 12, y: drag.start.y + 12 };
    await pointer('mouseMoved', firstPoint, true);
    await waitDOM(main, '!!document.querySelector(".task-drag-ghost")', '整卡拖拽浮层');
    const ghostFirst = await evaluate(main, 'document.querySelector(".task-drag-ghost").getBoundingClientRect().toJSON()');
    assert.ok(Math.abs(ghostFirst.width - drag.width) < 1, '跟随鼠标的是整张卡片');
    await pointer('mouseMoved', drag.end, true);
    const ghostLast = await evaluate(main, 'document.querySelector(".task-drag-ghost").getBoundingClientRect().toJSON()');
    assert.ok(Math.abs(ghostLast.x - ghostFirst.x - drag.end.x + firstPoint.x) < 2, '拖拽浮层跟随水平指针');
    assert.ok(Math.abs(ghostLast.y - ghostFirst.y - drag.end.y + firstPoint.y) < 2, '拖拽浮层跟随垂直指针');
    await screenshot(main, 'task-card-drag-dark-760x640');
    await key(main, 'Escape');
    // 取消后的延迟松手仍不能变成手柄点击，不依赖短时超时来保护状态。
    await new Promise((resolve) => setTimeout(resolve, 850));
    await pointer('mouseReleased', drag.end);
    await waitDOM(main, '!document.querySelector(".task-drag-ghost")', '取消后清理拖拽浮层');
    assert.deepEqual((await state(main)).tasks.map((task) => task.id), order, 'Escape不提交排序');
    assert.equal((await state(main)).selectedTaskId, beforeDrag.selectedTaskId, '取消拖拽后的松手不切换任务');
    await expandSidebar(main);
    await pointer('mousePressed', drag.start, true);
    await pointer('mouseMoved', firstPoint, true);
    await waitDOM(main, '!!document.querySelector(".task-drag-ghost")', '失焦前拖拽浮层');
    // 模拟浏览器页面收到失焦通知，检查取消路径；不代表原生窗口失焦验收。
    await evaluate(main, 'window.dispatchEvent(new Event("blur"))');
    await waitDOM(main, '!document.querySelector(".task-drag-ghost")', '失焦后清理拖拽浮层');
    await pointer('mouseReleased', firstPoint);
    assert.deepEqual((await state(main)).tasks.map((task) => task.id), order, '失焦后的松手不提交排序');
    assert.equal((await state(main)).selectedTaskId, beforeDrag.selectedTaskId, '失焦拖拽后不切换任务');
    await expandSidebar(main);
    await pointer('mousePressed', drag.start, true);
    await pointer('mouseMoved', firstPoint, true);
    await pointer('mouseMoved', drag.end, true);
    await pointer('mouseReleased', drag.end);
    await waitUntil(async () => JSON.stringify((await state(main)).tasks.map((task) => task.id)) !== JSON.stringify(order), '落下后保存排序');
    assert.equal(await evaluate(main, '!!document.querySelector(".task-drag-ghost")'), false);
    const reordered = (await state(main)).tasks.map((task) => task.id);
    assert.equal(reordered.length, order.length);
    assert.deepEqual([...reordered].sort(), [...order].sort());
    await click(main, '.sidebar-row:last-child .task-menu-trigger');
    await waitDOM(main, '!!document.querySelector(".task-menu-options")', '底部菜单打开');
    assert.equal(await evaluate(main, 'getComputedStyle(document.activeElement).outlineStyle'), 'none', '鼠标打开菜单后的主动聚焦不显示外围光圈');
    const geometry = await evaluate(main, '(() => { const menu=document.querySelector(".task-menu-options"),r=menu.getBoundingClientRect(); window.__qaMenuTrigger=document.querySelector(".sidebar-row:last-child .task-menu-trigger"); return {parent:menu.parentElement.tagName,rect:r.toJSON(),viewport:{width:innerWidth,height:innerHeight},hit:menu.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}; })()');
    assert.equal(geometry.parent, 'BODY'); assert.ok(geometry.hit); assert.ok(geometry.rect.top >= 0 && geometry.rect.bottom <= geometry.viewport.height);
    await screenshot(main, 'menu-bottom-dark-760x640');
    await key(main, 'Escape');
    assert.equal(await evaluate(main, '!!document.querySelector(".task-menu-options")'), false);
    assert.equal(await evaluate(main, 'document.activeElement === window.__qaMenuTrigger'), true);
    assert.equal(await evaluate(main, 'document.querySelector(".sidebar-toggle").getAttribute("aria-expanded")'), 'true');
    return { ...geometry, dragFollowedPointer: true, delayedReleaseKeptOrder: true, blurKeptOrder: true, reordered };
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
    await waitDOM(timer, 'document.querySelector(".timer-widget").getBoundingClientRect().width-document.querySelector(".clock").getBoundingClientRect().width<=18', '文字测量及收起过渡完成');
    assert.equal(await evaluate(timer, 'document.documentElement.dataset.theme'), 'dark');
    assert.equal((await state(timer)).activeTaskId, rustId);
    const idle = await evaluate(timer, `(() => {const widget=document.querySelector('.timer-widget'),clock=widget.querySelector('.clock');return {frame:widget.getBoundingClientRect().toJSON(),clock:clock.getBoundingClientRect().toJSON(),border:getComputedStyle(widget).borderWidth,expanded:widget.classList.contains('expanded')};})()`);
    assert.equal(idle.expanded, false);
    assert.equal(idle.border, '1px');
    assert.ok(idle.frame.width - idle.clock.width <= 18, '细边框紧贴数字');
    assert.ok(Math.abs(idle.frame.x + idle.frame.width / 2 - idle.clock.x - idle.clock.width / 2) < 1, '时间水平居中');
    await screenshot(timer, 'timer-window-idle-dark-380x260');
    const point = { x: idle.frame.x + idle.frame.width / 2, y: idle.frame.y + idle.frame.height / 2 };
    await command('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point, button: 'none' }, timer);
    await waitDOM(timer, 'document.querySelector(".timer-widget").classList.contains("expanded")', '悬停展开小窗');
    await click(timer, '.pin-control');
    await screenshot(timer, 'timer-window-expanded-dark-380x260');
    await command('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2, button: 'none' }, timer);
    await waitDOM(timer, '!document.querySelector(".timer-widget").classList.contains("expanded")', '鼠标点击后移开仍收起');
    assert.equal(await evaluate(timer, 'document.querySelectorAll(".resize-handle").length'), 8);
    await key(timer, 'Tab');
    await waitDOM(timer, 'document.querySelector(".timer-widget").classList.contains("expanded")', '键盘进入展开操作');
    await key(timer, 'Escape');
    await waitDOM(timer, '!document.querySelector(".timer-widget").classList.contains("expanded")', 'Escape收起小窗');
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
    const primary = await evaluate(main, 'document.querySelector(".focus-primary").getBoundingClientRect().toJSON()');
    for(const {selector,rect} of geometry) { assert.ok(rect.left>=primary.left && rect.right<=primary.right,selector); assert.ok(rect.top>=60 && rect.bottom<=640,selector); }
    const targetText = await evaluate(main, 'document.querySelector(".focus-timer-progress").textContent');
    assert.ok(targetText.replace(/\s/g, '').includes('125小时'), '超过60分钟的目标使用小时');
    await screenshot(main,'main-long-clock-dark-760x640');
    await evaluateModule(main, '/src/lib/preview-store.ts', `await module.preview.saveTask(${JSON.stringify(original)},${JSON.stringify(rustId)});`);
    try {
      // 同一已暂停任务临时缩短目标，检查超时圆环；不切换会话或增加学习记录。
      await evaluateModule(main, '/src/lib/preview-store.ts', `await module.preview.saveTask({...${JSON.stringify(original)},targetMinutes:45},${JSON.stringify(rustId)});`);
      await waitDOM(main, '!!document.querySelector(".focus-timer.is-overtime")', '超时圆环');
      await assertIndicator('--paused-indicator');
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

  await check('点击已投入内联修正，校验取消和运行中保存不打断计时', async () => {
    await navigate(main, '计时');
    const original = await state(main);
    const task = original.tasks.find((item) => item.id === rustId);
    await click(main, '.focus-timer-progress .elapsed-value');
    await fill(main, '.focus-timer-progress .elapsed-input', '01:99:00');
    await key(main, 'Enter');
    await waitDOM(main, 'document.querySelector(".focus-timer-progress .elapsed-input")?.getAttribute("aria-invalid")==="true"', '无效时分秒提示');
    assert.deepEqual((await state(main)).tasks, original.tasks);
    await key(main, 'Escape');
    assert.equal(await evaluate(main, '!!document.querySelector(".elapsed-input")'), false);
    await click(main, '.focus-timer-toggle');
    const running = await state(main);
    await click(main, '.focus-timer-progress .elapsed-value');
    await fill(main, '.focus-timer-progress .elapsed-input', '00:10:00');
    await key(main, 'Enter');
    await waitDOM(main, '!document.querySelector(".elapsed-input")', '保存已投入');
    const changed = await state(main);
    assert.equal(changed.isRunning, true);
    assert.equal(changed.activeRecordId, running.activeRecordId);
    assert.equal(changed.tasks.find((item) => item.id === rustId).completed, task.completed);
    assert.ok(Math.abs(changed.tasks.find((item) => item.id === rustId).elapsedSeconds - 600) <= 2);
    assert.equal(changed.records.at(-1).source, 'adjustment');
    await click(main, '.focus-timer-toggle');
    await expandSidebar(main);
    const rowSelector = `.sidebar-row[data-task-id="${rustId}"]`;
    const baseline = await evaluate(main, `(() => {const row=document.querySelector(${JSON.stringify(rowSelector)});return ['.elapsed-value','.task-time-text>span'].map(selector=>row.querySelector(selector).getBoundingClientRect().toJSON());})()`);
    assert.ok(Math.abs(baseline[0].top - baseline[1].top) < 1, '已投入与目标数字同一行、同一基线');
    await click(main, `${rowSelector} .elapsed-value`);
    await fill(main, `${rowSelector} .elapsed-input`, '00:00:00');
    await evaluate(main, `window.__stableElapsedInput=document.querySelector(${JSON.stringify(`${rowSelector} .elapsed-input`)});`);
    await evaluateModule(main, '/src/lib/preview-store.ts', `await module.preview.toggle(${JSON.stringify(rustId)});for(let i=0;i<4;i++){await new Promise(resolve=>setTimeout(resolve,400));const task=module.preview.current().tasks.find(task=>task.id===${JSON.stringify(rustId)});await module.preview.saveTask({...task},task.id);}`);
    assert.equal(await evaluate(main, `window.__stableElapsedInput===document.querySelector(${JSON.stringify(`${rowSelector} .elapsed-input`)})`), true, '持续计时及相同ID的新快照保留输入节点');
    assert.equal(await evaluate(main, 'window.__stableElapsedInput.value'), '00:00:00', '快照刷新保留未提交草稿');
    assert.equal(await evaluate(main, 'document.activeElement===window.__stableElapsedInput'), true, '刷新后焦点仍在输入框');
    await evaluate(main, 'window.__stableElapsedInput.blur()');
    assert.equal(await evaluate(main, 'window.__stableElapsedInput.isConnected'), true, '临时失焦保留草稿');
    await evaluate(main, 'window.__stableElapsedInput.focus()');
    await key(main, 'Enter');
    assert.ok((await state(main)).tasks.find((item) => item.id === rustId).elapsedSeconds <= 1);
    assert.equal((await state(main)).isRunning, true, '修正后计时继续');
    await click(main, `${rowSelector} .sidebar-play`);
    await screenshot(main, 'elapsed-editor-result-dark-1180x850');
    await evaluateModule(main, '/src/lib/preview-store.ts', `await module.preview.setElapsed(${JSON.stringify(rustId)},${task.elapsedSeconds});`);
    return { keptRunning: true, correctionSource: 'adjustment', baseline };
  });

  await check('统计自动汇总、柱形悬停离开清理、占比联动和记录编辑入口', async () => {
    await navigate(main, '计时');
    await click(main, '.focus-timer-toggle');
    await navigate(main, '记录');
    await waitDOM(main, '!!document.querySelector(".statistics")', '统计界面');
    await click(main, '.periods button:last-child');
    await evaluate(main, `for(const [label,value]of [['统计开始日期','2020-01-01'],['统计结束日期','2030-12-31']]){const input=document.querySelector('input[aria-label="'+label+'"]');input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));}`);
    await waitDOM(main, 'document.querySelector(".range-caption").textContent.includes("2020-01-01")', '自定义范围');
    const count = await evaluate(main, 'Number(document.querySelector(".statistics").dataset.bucketCount)');
    assert.ok(count <= 32 && count > 0);
    const bar = await evaluate(main, `(() => {const el=[...document.querySelectorAll('[data-statistics-bar]')].find(el=>el.getBoundingClientRect().height>1);return el?.getBoundingClientRect().toJSON();})()`);
    assert.ok(bar, '真实记录存在可悬停柱形');
    await pointer('mouseMoved', { x: bar.x + bar.width / 2, y: bar.y + bar.height / 2 });
    await waitDOM(main, '!!document.querySelector(".chart-tooltip")', '柱形明细');
    await pointer('mousePressed', { x: bar.x + bar.width / 2, y: bar.y + bar.height / 2 }, true);
    await pointer('mouseReleased', { x: bar.x + bar.width / 2, y: bar.y + bar.height / 2 });
    await screenshot(main, 'statistics-trend-hover-dark-1180x850');
    await pointer('mouseMoved', { x: bar.x + bar.width + 8, y: bar.y + bar.height / 2 });
    await waitDOM(main, '!document.querySelector(".chart-tooltip")', '点击后移开柱形也清理提示');
    await click(main, '.chart-switch button:last-child');
    await waitDOM(main, '!!document.querySelector("[data-statistics-task]")', '任务占比');
    const share = await evaluate(main, 'document.querySelector("[data-statistics-task]").getBoundingClientRect().toJSON()');
    await pointer('mouseMoved', { x: share.x + 20, y: share.y + share.height / 2 });
    assert.equal(await evaluate(main, 'document.querySelectorAll(".segment.active").length'), 1);
    await pointer('mouseMoved', { x: 100, y: 100 });
    assert.equal(await evaluate(main, 'document.querySelectorAll(".segment.active").length'), 0);
    await screenshot(main, 'statistics-share-dark-1180x850');
    await evaluateModule(main, '/src/lib/appearance.ts', 'module.appearance.setTheme("light");');
    await viewport(main, 760, 640);
    await screenshot(main, 'statistics-share-light-760x640');
    assert.ok(await evaluate(main, 'document.documentElement.scrollWidth<=innerWidth'));
    await click(main, '.record-details>summary');
    await waitDOM(main, '!!document.querySelector(".records-table")', '记录明细入口');
    await click(main, '.records-table button[aria-label^="编辑"]:not(:disabled)');
    await waitDOM(main, 'document.querySelector(".record-editor").open', '保留记录编辑');
    await key(main, 'Escape');
    await evaluateModule(main, '/src/lib/appearance.ts', 'module.appearance.setTheme("dark");');
    await viewport(main, 1180, 850);
    assert.equal((await state(main)).isRunning, true, '查看统计不暂停当前任务');
    await navigate(main, '计时');
    await click(main, '.focus-timer-toggle');
    return { bucketCount: count, clickDoesNotPin: true, linkedShare: true, keptRecordEditor: true };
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
