<script lang="ts">
  import { tick } from 'svelte';
  import { preview, businessPending } from '../lib/preview-store';
  import { businessError } from '../lib/native-business';
  import { formatClock } from '../lib/preview-model';
  import { elapsedInputValue, parseElapsedInput } from '../lib/elapsed-input';

  let { taskId, seconds, disabled = false }: { taskId: string; seconds: number; disabled?: boolean } = $props();
  const editorId = $props.id();
  let editing = $state(false);
  let editingTaskId = $state<string | null>(null);
  let draft = $state('');
  let error = $state('');
  let saving = $state(false);
  let input = $state<HTMLInputElement>();
  let trigger = $state<HTMLButtonElement>();

  // 点击已有数字直接编辑，不增加常驻操作按钮。
  async function begin(): Promise<void> {
    editingTaskId = taskId;
    draft = elapsedInputValue(seconds);
    error = '';
    editing = true;
    await tick();
    input?.focus();
    input?.select();
  }

  // 取消不保存，键盘操作后将焦点送回时间数字。
  async function cancel(restore = false): Promise<void> {
    if (saving) return;
    editing = false;
    editingTaskId = null;
    error = '';
    if (restore) { await tick(); trigger?.focus({ preventScroll: true }); }
  }

  // Enter 提交整秒修正，失败保留输入和错误，计时状态由业务层保持。
  async function save(): Promise<void> {
    if (saving || $businessPending) return;
    const value = parseElapsedInput(draft);
    if (value === null) { error = '请输入有效的时:分:秒，例如 01:30:00。'; return; }
    saving = true;
    const savedTaskId = editingTaskId ?? taskId;
    try {
      await preview.setElapsed(savedTaskId, value);
      if (taskId !== savedTaskId) return;
      editing = false;
      editingTaskId = null;
      error = '';
      await tick();
      trigger?.focus({ preventScroll: true });
    } catch (cause) { if (taskId === savedTaskId) error = businessError(cause); }
    finally { saving = false; }
  }

  // 表单嵌在任务卡内，阻止 Enter/Escape 冒泡触发侧栏或卡片操作。
  function keydown(event: KeyboardEvent): void {
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') void cancel(true);
    else void save();
  }

  // 原生快照会替换同一任务对象；仅身份真的切换时重置，秒数刷新不打断输入。
  $effect(() => {
    if (editingTaskId !== null && editingTaskId !== taskId) {
      editing = false;
      editingTaskId = null;
      error = '';
    }
  });
</script>

<span class="elapsed-editor" class:editing>
  {#if editing}
    <!-- 临时失焦保留草稿，用户用 Enter 保存或 Escape 取消，不因快照或窗口焦点变化丢失输入。 -->
    <input bind:this={input} bind:value={draft} class="elapsed-input" aria-label="已投入时长，时分秒" title="回车保存，Esc 取消" aria-invalid={!!error} aria-describedby={error ? `elapsed-error-${editorId}` : undefined} onkeydown={keydown} disabled={saving} spellcheck="false" autocomplete="off" />
  {:else}
    <button bind:this={trigger} type="button" class="elapsed-value" onclick={begin} disabled={disabled || $businessPending} aria-label={`调整已投入时长 ${formatClock(seconds)}`} title="点击调整已投入时长">{formatClock(seconds)}</button>
  {/if}
  {#if error}<span class="elapsed-error" id={`elapsed-error-${editorId}`} role="alert">{error}</span>{/if}
</span>

<style>
  .elapsed-editor { position: relative; display: inline-flex; align-items: baseline; flex: 0 0 auto; line-height: inherit; }
  .elapsed-value { padding: 0; border: 0; background: transparent; color: inherit; font: inherit; font-weight: 600; line-height: inherit; white-space: nowrap; border-radius: 2px; }
  .elapsed-value:hover:not(:disabled) { text-decoration: underline; text-underline-offset: 3px; }
  .elapsed-input { width: 10ch; max-width: 100%; height: 24px; padding: 0 3px; border: 1px solid var(--accent); border-radius: 3px; background: var(--field); color: var(--ink); font: inherit; line-height: 20px; }
  .elapsed-input[aria-invalid='true'] { border-color: var(--danger); }
  .elapsed-error { position: absolute; left: 0; bottom: calc(100% + 6px); z-index: 20; width: max-content; max-width: 240px; padding: 8px 10px; background: var(--paper); color: var(--danger); border: 1px solid var(--rule); border-radius: var(--radius-control); font: 13px/1.5 var(--font-ui); white-space: normal; }
</style>
