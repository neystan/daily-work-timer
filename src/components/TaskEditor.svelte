<!-- Intent: 安静地安排一项工作；Hierarchy: 名称先行、目标周期同组、有效期独立；Palette: 纸白石墨苔绿；Depth: 仅弹窗轻浮层；Surfaces: 近白账页与内凹输入；Typography: 18/14/12 层次；Spacing: 4px 网格、24px 分组、44px 控件。 -->
<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { X } from '@lucide/svelte';
  import Button from './Button.svelte';
  import type { Task, TaskCycle, TaskDraft } from '../lib/types';
  import type { TaskEditorSession } from '../lib/editor-session';
  import { businessError } from '../lib/native-business';
  import { dateTimeInput, inputInstant, localDateTimeTimestamp, timeZoneLabel, resolveTimeZone } from '../lib/time-zone';

  let { open, task, timeZone = 'system', isRunning = false, session = null, onclose, onsave }: {
    open: boolean;
    task: Task | null;
    timeZone?: string;
    isRunning?: boolean;
    session?: TaskEditorSession | null;
    onclose: () => void;
    onsave: (draft: TaskDraft, id?: string) => boolean | void | Promise<boolean | void>;
  } = $props();

  let dialog = $state<HTMLDialogElement>();
  let title = $state('');
  let targetMinutes = $state('60');
  let cycle = $state<TaskCycle>('daily');
  let customMinutes = $state('120');
  let validFrom = $state('');
  let validUntil = $state('');
  let note = $state('');
  let errors = $state<Record<string, string>>({});
  let saving = $state(false);
  const initialSession = untrack(() => session);
  let restorePending = untrack(() => open) && initialSession !== null;
  let openedTaskId: string | null | undefined;

  export function snapshot(): TaskEditorSession {
    return {
      taskId: task?.id ?? null, title, targetMinutes, cycle, customMinutes,
      validFrom, validUntil, note, errors: { ...errors },
    };
  }

  function restoreDraft(saved: TaskEditorSession) {
    title = saved.title;
    targetMinutes = saved.targetMinutes;
    cycle = saved.cycle;
    customMinutes = saved.customMinutes;
    validFrom = saved.validFrom;
    validUntil = saved.validUntil;
    note = saved.note;
    errors = { ...saved.errors };
  }

  function loadDraft(source: Task | null) {
    title = source?.title ?? '';
    targetMinutes = String(source?.targetMinutes ?? 60);
    cycle = source?.cycle ?? 'daily';
    customMinutes = String(source?.customMinutes ?? 120);
    validFrom = source?.validFrom ? dateTimeInput(source.validFrom, timeZone) : dateTimeInput(Date.now(), timeZone);
    validUntil = source?.validUntil ? dateTimeInput(source.validUntil, timeZone) : '';
    note = source?.note ?? '';
    errors = {};
  }

  $effect(() => {
    if (!dialog) return;
    if (open) {
      const taskId = task?.id ?? null;
      if (!dialog.open || openedTaskId !== taskId) {
        untrack(() => {
          if (restorePending && initialSession?.taskId === taskId) restoreDraft(initialSession);
          else loadDraft(task);
          restorePending = false;
          openedTaskId = taskId;
        });
      }
      if (!dialog.open) {
        dialog.showModal();
        dialog.querySelector<HTMLInputElement>('#task-title')?.focus();
      }
    } else {
      restorePending = false;
      openedTaskId = undefined;
      if (dialog.open) dialog.close();
    }
  });

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (saving) return;
    const nextErrors: Record<string, string> = {};
    if (!title.trim()) nextErrors.title = '请填写任务名称。';
    if (!/^\d+$/.test(targetMinutes) || Number(targetMinutes) < 1 || !Number.isSafeInteger(Number(targetMinutes))) {
      nextErrors.targetMinutes = '目标时长需为大于 0 的整数分钟。';
    }
    if (cycle === 'custom' && (!/^\d+$/.test(customMinutes) || Number(customMinutes) < 1 || !Number.isSafeInteger(Number(customMinutes)))) {
      nextErrors.customMinutes = '自定义周期需为大于 0 的整数分钟。';
    }
    if (task && isRunning && (cycle !== task.cycle || (cycle === 'custom' && Number(customMinutes) !== task.customMinutes))) nextErrors.cycle = '更换周期前，请先暂停当前计时。';
    const fromValue = inputInstant(validFrom, timeZone, task?.validFrom);
    const untilValue = validUntil ? inputInstant(validUntil, timeZone, task?.validUntil) : '';
    const from = localDateTimeTimestamp(fromValue, timeZone);
    const until = localDateTimeTimestamp(untilValue, timeZone);
    if (!validFrom || !Number.isFinite(from)) nextErrors.validFrom = '请选择有效的开始时间。';
    if (validUntil && !Number.isFinite(until)) nextErrors.validUntil = '请选择有效的结束时间。';
    else if (validUntil && Number.isFinite(from) && until <= from) nextErrors.validUntil = '结束时间需晚于开始时间。';
    errors = nextErrors;
    if (Object.keys(nextErrors).length) {
      await tick();
      dialog?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    saving = true;
    try {
      const result = await onsave({
        title: title.trim(), note: note.trim(), cycle,
        targetMinutes: Number(targetMinutes),
        customMinutes: cycle === 'custom' ? Number(customMinutes) : Number(task?.customMinutes || 120),
        validFrom: fromValue, validUntil: untilValue,
      }, task?.id);
      if (result !== false) onclose();
    } catch (error) { errors = { ...errors, save: businessError(error) }; }
    finally { saving = false; }
  }

  function cancel(event: Event) {
    event.preventDefault();
    if (!saving) onclose();
  }
</script>

<dialog bind:this={dialog} data-requested-open={open} class="task-editor" aria-labelledby="task-editor-title" aria-describedby="task-editor-description" oncancel={cancel}>
  <form onsubmit={save} novalidate aria-busy={saving}>
    <header class="editor-header">
      <div>
        <p class="eyebrow">安排下一段投入</p>
        <h2 id="task-editor-title">{task ? '编辑任务' : '新建任务'}</h2>
        <p id="task-editor-description" class="muted">设定目标，给专注留一段时间。</p>
      </div>
      <Button variant="ghost" size="icon" type="button" aria-label="关闭任务编辑器" disabled={saving} onclick={onclose}><X size={20} strokeWidth={1.7} /></Button>
    </header>

    <div class="editor-body" inert={saving}>
      <div class="field-group">
        <label class="field-label" for="task-title">任务名称 <span class="required" aria-hidden="true">*</span></label>
        <input class="field" id="task-title" bind:value={title} placeholder="例如：阅读《设计心理学》" required aria-invalid={!!errors.title} aria-describedby={errors.title ? 'task-title-error' : undefined} />
        {#if errors.title}<p class="field-error" id="task-title-error">{errors.title}</p>{/if}
      </div>

      <section class="editor-section" aria-labelledby="target-group-title">
        <h3 id="target-group-title">目标与周期</h3>
        <div class="form-grid">
          <div class="field-group">
            <label class="field-label" for="task-target">目标时长 / 分钟 <span class="required" aria-hidden="true">*</span></label>
            <input class="field" id="task-target" type="number" min="1" step="1" value={targetMinutes} oninput={(event) => targetMinutes = event.currentTarget.value} required aria-invalid={!!errors.targetMinutes} aria-describedby={errors.targetMinutes ? 'task-target-error' : undefined} />
            {#if errors.targetMinutes}<p class="field-error" id="task-target-error">{errors.targetMinutes}</p>{/if}
          </div>
          <div class="field-group">
            <label class="field-label" for="task-cycle">累计周期</label>
            <select class="field" id="task-cycle" bind:value={cycle} aria-invalid={!!errors.cycle} aria-describedby={errors.cycle ? 'task-cycle-error' : undefined}>
              <option value="daily">每天</option><option value="weekly">每周</option><option value="custom">自定义周期</option><option value="total">累计总时长</option>
            </select>
            {#if errors.cycle}<p class="field-error" id="task-cycle-error">{errors.cycle}</p>{/if}
          </div>
        </div>
        {#if cycle === 'custom'}
          <div class="field-group custom-cycle">
            <label class="field-label" for="task-custom">每个周期 / 分钟 <span class="required" aria-hidden="true">*</span></label>
            <input class="field" id="task-custom" type="number" min="1" step="1" value={customMinutes} oninput={(event) => customMinutes = event.currentTarget.value} required aria-invalid={!!errors.customMinutes} aria-describedby={errors.customMinutes ? 'task-custom-error' : 'task-custom-hint'} />
            <p class="field-hint" id="task-custom-hint">以有效期开始时间作为周期起点。</p>
            {#if errors.customMinutes}<p class="field-error" id="task-custom-error">{errors.customMinutes}</p>{/if}
          </div>
        {/if}
      </section>

      <section class="editor-section" aria-labelledby="validity-group-title">
        <h3 id="validity-group-title">有效时间</h3>
        <p class="field-hint">当前时区：{timeZoneLabel(resolveTimeZone(timeZone))}</p>
        <div class="form-grid">
          <div class="field-group">
            <label class="field-label" for="task-from">开始时间 <span class="required" aria-hidden="true">*</span></label>
            <input class="field" id="task-from" type="datetime-local" bind:value={validFrom} required aria-invalid={!!errors.validFrom} aria-describedby={errors.validFrom ? 'task-from-error' : undefined} />
            {#if errors.validFrom}<p class="field-error" id="task-from-error">{errors.validFrom}</p>{/if}
          </div>
          <div class="field-group">
            <label class="field-label" for="task-until">结束时间 <span class="optional">可选</span></label>
            <input class="field" id="task-until" type="datetime-local" bind:value={validUntil} aria-invalid={!!errors.validUntil} aria-describedby={errors.validUntil ? 'task-until-error' : 'task-until-hint'} />
            <p class="field-hint" id="task-until-hint">留空则长期有效。</p>
            {#if errors.validUntil}<p class="field-error" id="task-until-error">{errors.validUntil}</p>{/if}
          </div>
        </div>
      </section>

      <div class="field-group">
        <label class="field-label" for="task-note">备注 <span class="optional">可选</span></label>
        <textarea class="field" id="task-note" bind:value={note} rows="3" placeholder="留一句提醒，方便下次接着做。"></textarea>
      </div>
    </div>
    {#if errors.save}<p class="field-error save-error" role="alert">{errors.save}</p>{/if}
    <footer class="editor-footer">
      <span class="footer-note">完成标记与计时分别控制</span>
      <div class="footer-actions"><Button type="button" variant="secondary" disabled={saving} onclick={onclose}>取消</Button><Button type="submit" variant="primary" disabled={saving}>{saving ? '正在保存…' : task ? '保存修改' : '创建任务'}</Button></div>
    </footer>
  </form>
</dialog>

<style>
  .task-editor { width: min(640px, calc(100vw - 32px)); max-height: calc(100dvh - 48px); padding: 0; border: 1px solid var(--rule); border-radius: var(--radius-panel); background: var(--paper); color: var(--ink); box-shadow: 0 16px 64px color-mix(in srgb, var(--ink) 16%, transparent); }
  .task-editor::backdrop { background: color-mix(in srgb, var(--ink) 30%, transparent); }
  form { margin: 0; }
  .editor-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding: 24px 24px 20px; border-bottom: 1px solid var(--rule); }
  h2 { margin: 4px 0 8px; font-size: 22px; font-weight: 600; letter-spacing: -.02em; }
  .editor-header .muted { margin: 0; font-size: 13px; }
  .editor-body { display: grid; gap: 24px; padding: 24px; }
  .field-group { display: grid; align-content: start; gap: 8px; min-width: 0; }
  .field-label { display: flex; align-items: baseline; gap: 4px; }
  .field { min-height: 44px; width: 100%; }
  textarea.field { min-height: 68px; resize: vertical; }
  .editor-section { display: grid; gap: 16px; }
  h3 { margin: 0; color: var(--ink-secondary); font-size: 13px; font-weight: 600; }
  .required { color: var(--sage); }
  .optional { margin-left: 4px; color: var(--ink-muted); font-weight: 400; font-size: 12px; }
  .field-hint, .field-error { margin: 0; font-size: 12px; line-height: 1.5; }
  .save-error { padding: 0 24px 16px; }
  .field-hint { color: var(--ink-muted); }
  .field-error { color: var(--danger); }
  .field[aria-invalid="true"] { border-color: var(--danger); }
  .custom-cycle { max-width: 280px; }
  .editor-footer { position: sticky; bottom: 0; display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 20px 24px; border-top: 1px solid var(--rule); background: var(--panel); }
  .footer-note { color: var(--ink-muted); font-size: 12px; }
  .footer-actions { display: flex; gap: 8px; }
  @media (max-width: 560px) { .editor-header, .editor-body { padding: 20px; } .editor-footer { flex-wrap: wrap; padding: 16px 20px; } .footer-actions { margin-left: auto; } }
</style>
