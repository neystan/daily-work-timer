import type { TaskEditorSession, HistoryViewSession } from './editor-session';

interface FocusSession {
  path: string;
  start: number | null;
  end: number | null;
  direction: 'forward' | 'backward' | 'none' | null;
}

export interface MainViewSession {
  screen: 'focus' | 'history' | 'settings';
  sidebarOpen?: boolean;
  immersive?: boolean;
  sidebarScroll?: number;
  filter: 'all' | 'pending' | 'completed';
  editingTaskId: string | null;
  editorOpen: boolean;
  editorDraft: TaskEditorSession | null;
  history: HistoryViewSession | null;
  removal: { type: 'task' | 'record'; id: string; title: string } | null;
  focus: FocusSession | null;
  scroll: { x: number; y: number };
}

/** Keep only a locator and text selection, never an element from the detached tree. */
export function captureFocus(root: HTMLElement): FocusSession | null {
  const focused = root.ownerDocument.activeElement;
  if (!(focused instanceof HTMLElement) || !root.contains(focused)) return null;
  const parts: string[] = [];
  let current: Element | null = focused;
  while (current && current !== root) {
    const siblings: Element[] = current.parentElement
      ? Array.from(current.parentElement.children).filter((item) => item.localName === current!.localName)
      : [];
    parts.unshift(`${current.localName}:nth-of-type(${siblings.indexOf(current) + 1})`);
    current = current.parentElement;
  }
  const text = focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement ? focused : null;
  return {
    path: `:scope > ${parts.join(' > ')}`,
    start: text?.selectionStart ?? null,
    end: text?.selectionEnd ?? null,
    direction: text?.selectionDirection ?? null,
  };
}

export function restoreFocus(root: HTMLElement, focus: FocusSession | null): void {
  if (!focus) return;
  const element = root.querySelector<HTMLElement>(focus.path);
  if (!element) return;
  const modal = root.querySelector('dialog[open]');
  if (modal && !modal.contains(element)) return;
  element.focus({ preventScroll: true });
  if (focus.start !== null && focus.end !== null
    && (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) {
    try { element.setSelectionRange(focus.start, focus.end, focus.direction ?? undefined); }
    catch { /* Number and date fields do not expose a selection range. */ }
  }
}
