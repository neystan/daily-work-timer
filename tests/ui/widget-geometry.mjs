import assert from 'node:assert/strict';

/** 用同源隔离 iframe 模拟几何回执，实际挂载产品组件而不启用 Tauri 业务。 */
export async function runWidgetGeometryRegression({ session, evaluate, waitDOM, screenshot }) {
  const theme = await evaluate(session, 'document.documentElement.dataset.theme || "light"');
  /** 连续采样真实组件的屏幕坐标，覆盖尺寸回执落地过程而非只比较两个端点。 */
  async function trackAnchor(action) {
    return evaluate(session, `(async()=>{
      const frame=document.querySelector('#widget-geometry-fixture'),doc=frame.contentDocument,view=frame.contentWindow,samples=[];
      const sample=()=>{const outer=frame.getBoundingClientRect(),clock=doc.querySelector('.clock'),rect=clock.getBoundingClientRect();samples.push({x:outer.left+rect.left,y:outer.top+rect.top,font:view.getComputedStyle(clock).fontSize});};
      sample();${action};
      const until=performance.now()+450;
      await new Promise((resolve,reject)=>{
        let pending=0,done=false;
        // 绘制停止时主动失败并取消残留采样，错误保留帧数和页面前后台状态。
        const finish=(error)=>{if(done)return;done=true;clearTimeout(watchdog);cancelAnimationFrame(pending);error?reject(error):resolve();};
        const watchdog=setTimeout(()=>finish(new Error('小窗动画采样等待超时，已采样'+samples.length+'帧；页面可见性：'+document.visibilityState)),900);
        const next=()=>{if(done)return;sample();if(performance.now()<until)pending=requestAnimationFrame(next);else finish();};
        pending=requestAnimationFrame(next);
      });
      return samples;
    })()`);
  }
  /** 数字左端、基线及字号全程稳定，允许浏览器布局的一像素以内取整。 */
  function assertAnchor(samples, label) {
    assert.ok(samples.length > 5, `${label} 必须覆盖多个中间帧`);
    assert.ok(samples.every((sample) => Math.abs(sample.x - samples[0].x) < 1 && Math.abs(sample.y - samples[0].y) < 1), `${label} 数字不能跟随展开边框移动`);
    assert.ok(samples.every((sample) => sample.font === samples[0].font), `${label} 数字字号保持不变`);
  }
  await evaluate(session, `(async()=>{
    const frame=document.createElement('iframe');frame.id='widget-geometry-fixture';frame.title='隔离小窗几何测试';frame.style.cssText='position:fixed;left:100px;top:80px;width:160px;height:52px;border:0;z-index:500;background:var(--paper)';document.body.append(frame);
    const svelte=performance.getEntriesByType('resource').map(entry=>entry.name).find(name=>new URL(name).pathname.endsWith('/svelte.js'));
    if(!svelte)throw new Error('页面未加载 Svelte 挂载接口');
    frame.srcdoc='<html><head><base href="'+location.origin+'/"></head><body style="margin:0"><div id="fixture"></div><script type="module">import {mount} from '+JSON.stringify(svelte)+';import Fixture from "/tests/ui/fixtures/WidgetGeometry.svelte";import "/src/styles.css";mount(Fixture,{target:document.getElementById("fixture")});<'+ '/script></body></html>';
  })()`);
  try {
    await waitDOM(session, '!!document.querySelector("#widget-geometry-fixture").contentWindow.__widgetGeometryFixture', '隔离几何夹具');
    await evaluate(session, 'new Promise(resolve=>setTimeout(resolve,100))');
    assert.equal(await evaluate(session, 'document.querySelector("#widget-geometry-fixture").contentWindow.__widgetGeometryFixture.calls.length'), 0, '预备页面可以测量数字，但不能提前改变原生窗口尺寸');
    await evaluate(session, 'document.querySelector("#widget-geometry-fixture").contentWindow.__widgetGeometryFixture.layout(true)');
    await evaluate(session, 'new Promise(resolve=>setTimeout(resolve,300))');
    const hour = await evaluate(session, `(()=>{const frame=document.querySelector('#widget-geometry-fixture');return {width:frame.clientWidth,text:frame.contentDocument.querySelector('.clock').textContent};})()`);
    assert.equal(hour.text, '01:00:00');
    const openingFrames = await trackAnchor(`doc.querySelector('.timer-widget').dispatchEvent(new view.PointerEvent('pointerenter',{clientX:20,clientY:20}))`);
    assertAnchor(openingFrames, '悬停展开');
    const expanded = await evaluate(session, `(()=>{const frame=document.querySelector('#widget-geometry-fixture');return {width:frame.clientWidth,height:frame.clientHeight,calls:frame.contentWindow.__widgetGeometryFixture.calls.length};})()`);
    assert.equal(expanded.width, 232);
    assert.equal(expanded.height, 82);
    await screenshot(session, `widget-geometry-expanded-${theme}`);

    await evaluate(session, `(()=>{const frame=document.querySelector('#widget-geometry-fixture');frame.contentDocument.querySelector('.timer-widget').dispatchEvent(new frame.contentWindow.PointerEvent('pointerleave',{clientX:20,clientY:20}));})()`);
    await evaluate(session, 'new Promise(resolve=>setTimeout(resolve,150))');
    assert.equal(await evaluate(session, 'document.querySelector("#widget-geometry-fixture").contentDocument.querySelector(".timer-widget").classList.contains("expanded")'), true, '指针仍在内容内的合成离开事件不能反复触发收起');
    await evaluate(session, `(()=>{const frame=document.querySelector('#widget-geometry-fixture');frame.contentWindow.__widgetGeometryFixture.viewport(188,72);})()`);
    await evaluate(session, 'new Promise(resolve=>setTimeout(resolve,150))');
    assert.equal(await evaluate(session, 'document.querySelector("#widget-geometry-fixture").contentWindow.__widgetGeometryFixture.calls.length'), expanded.calls, '非用户的晚到尺寸事件不能生成新的展开目标');
    await evaluate(session, `document.querySelector('#widget-geometry-fixture').contentWindow.__widgetGeometryFixture.viewport(232,82)`);

    const formatFrames = await trackAnchor(`view.__widgetGeometryFixture.elapsed(1)`);
    assertAnchor(formatFrames, '小时切换分钟');
    assert.equal(await evaluate(session, 'document.querySelector("#widget-geometry-fixture").contentDocument.querySelector(".clock").textContent'), '59:59');
    const closingFrames = await trackAnchor(`doc.querySelector('.timer-widget').dispatchEvent(new view.PointerEvent('pointerleave',{clientX:-10,clientY:-10}))`);
    assertAnchor(closingFrames, '离开收起');
    const minute = await evaluate(session, `(()=>{const frame=document.querySelector('#widget-geometry-fixture'),clock=frame.contentDocument.querySelector('.clock');return {width:frame.clientWidth,text:clock.textContent,clockWidth:clock.scrollWidth};})()`);
    assert.ok(minute.width < hour.width - 20);
    assert.ok(Math.abs(minute.width - minute.clockWidth - 16) <= 1, '分钟格式保留紧贴数字的边框');
    await evaluate(session, `document.querySelector('#widget-geometry-fixture').contentWindow.__widgetGeometryFixture.elapsed(0)`);
    await evaluate(session, 'new Promise(resolve=>setTimeout(resolve,350))');
    assert.equal(await evaluate(session, 'document.querySelector("#widget-geometry-fixture").clientWidth'), hour.width);
    await screenshot(session, `widget-geometry-format-roundtrip-${theme}`);
    return { hour, expanded, minute, anchorFrames: { opening: openingFrames.length, format: formatFrames.length, closing: closingFrames.length }, preparedWithoutNativeWrites: true, ignoredSyntheticLeave: true, ignoredNonUserResize: true };
  } finally {
    await evaluate(session, `(()=>{const frame=document.querySelector('#widget-geometry-fixture');frame?.contentWindow.__widgetGeometryFixture?.dispose();frame?.remove();})()`);
  }
}
