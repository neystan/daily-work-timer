import assert from 'node:assert/strict';

/** 只在本次独立浏览器的自有 iframe 运行几何交接，产品业务仍为非原生预览。 */
export async function runSurfaceMorphRegression({ session, evaluate, waitDOM, screenshot }) {
  await evaluate(session, `(async()=>{
    const frame=document.createElement('iframe');frame.id='surface-morph-fixture';frame.title='隔离窗口过渡';frame.style.cssText='position:fixed;left:80px;top:80px;width:760px;height:640px;border:0;z-index:600;background:var(--paper)';document.body.append(frame);
    const svelte=performance.getEntriesByType('resource').map(entry=>entry.name).find(name=>new URL(name).pathname.endsWith('/svelte.js'));
    if(!svelte)throw new Error('页面未加载Svelte');
    frame.srcdoc='<html><head><base href="'+location.origin+'/"></head><body style="margin:0"><div id="fixture"></div><script type="module">import {mount} from '+JSON.stringify(svelte)+';import Fixture from "/tests/ui/fixtures/SurfaceMorph.svelte";import "/src/styles.css";mount(Fixture,{target:document.getElementById("fixture")});<'+ '/script></body></html>';
  })()`);
  try {
    await waitDOM(session, '!!document.querySelector("#surface-morph-fixture").contentWindow.__surfaceMorphFixture && !!document.querySelector("#surface-morph-fixture").contentDocument.querySelector(".flip-clock")', '隔离窗口过渡夹具');
    await evaluate(session, 'document.querySelector("#surface-morph-fixture").contentDocument.querySelector(".sidebar-toggle").click()');
    await waitDOM(session, '!document.querySelector("#surface-morph-fixture").contentDocument.querySelector(".sidebar-scroll").hidden', '夹具侧栏展开');
    await evaluate(session, 'new Promise(resolve=>setTimeout(resolve,260))');
    await evaluate(session, '(()=>{const list=document.querySelector("#surface-morph-fixture").contentDocument.querySelector(".sidebar-scroll");list.scrollTop=list.scrollHeight;})()');
    const results = [];
    for (const mode of ['timer', 'main']) {
      const result = await evaluate(session, `document.querySelector('#surface-morph-fixture').contentWindow.__surfaceMorphFixture.run(${JSON.stringify(mode)})`);
      assert.ok(result.samples.length >= 2);
      assert.equal(result.samples[0].progress, 0);
      assert.equal(result.samples.at(-1).progress, 1);
      assert.equal(result.samples[0].sourceOpacity, 1);
      assert.equal(result.samples.at(-1).targetOpacity, 1);
      assert.ok(result.samples.every((sample) => sample.finite));
      if (mode === 'timer') {
        assert.ok(result.sourceScroll > 0, '实际任务列表已滚动');
        assert.equal(result.copiedScroll, result.sourceScroll, '覆盖层首帧保持当前滚动位置');
      }
      assert.ok(result.targetClockWidth > 0);
      if (mode === 'main') assert.ok(result.targetColumns.startsWith('72px'), '目标宽主窗采用目标容器布局，不被冻结成源小窗的窄布局');
      assert.equal(await evaluate(session, 'document.querySelector("#surface-morph-fixture").contentDocument.querySelectorAll("[data-window-morph]").length'), 0, '交接后清除临时画布');
      await screenshot(session, `window-morph-${mode}`);
      results.push({ mode, frames: result.samples.length, targetClockWidth: result.targetClockWidth });
    }
    return results;
  } finally { await evaluate(session, 'document.querySelector("#surface-morph-fixture")?.remove()'); }
}
