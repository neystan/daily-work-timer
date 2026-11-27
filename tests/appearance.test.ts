import assert from 'node:assert/strict';
import test from 'node:test';
import { get } from 'svelte/store';
import { APPEARANCE_STORAGE_KEY, createAppearanceController, readAppearanceTheme, resolveAppearanceTheme } from '../src/lib/appearance.ts';

test('外观缺省和无效值使用浅色，读取失败不阻止界面打开', () => {
  for (const value of [undefined, null, '', 'light', 'system', 'DARK', {}, 1]) {
    assert.equal(resolveAppearanceTheme(value), 'light');
  }
  assert.equal(resolveAppearanceTheme('dark'), 'dark');
  assert.equal(readAppearanceTheme(null), 'light');
  assert.equal(readAppearanceTheme({ getItem: () => { throw new Error('restricted'); }, setItem: () => {} }), 'light');
});

test('切换立即更新当前界面，使用独立界面键保存并在重开后恢复', () => {
  const saved = new Map([['business-data', 'keep-this-value']]);
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); } };
  const root = { dataset: {} as { theme?: string } };
  const first = createAppearanceController();
  first.initialize(storage, root);
  assert.equal(root.dataset.theme, 'light');
  assert.equal(first.setTheme('dark'), true);
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(get(first), 'dark');
  assert.equal(saved.get(APPEARANCE_STORAGE_KEY), 'dark');
  assert.equal(saved.get('business-data'), 'keep-this-value');
  assert.equal(saved.size, 2);

  const reopened = createAppearanceController();
  const reopenedRoot = { dataset: {} as { theme?: string } };
  reopened.initialize(storage, reopenedRoot);
  assert.equal(get(reopened), 'dark');
  assert.equal(reopenedRoot.dataset.theme, 'dark');
});

test('保存失败仍保持当次外观，并向设置返回可提示的失败结果', () => {
  const theme = createAppearanceController();
  const root = { dataset: {} as { theme?: string } };
  theme.initialize({ getItem: () => null, setItem: () => { throw new Error('full'); } }, root);
  assert.equal(theme.setTheme('dark'), false);
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(get(theme), 'dark');
});

test('同步另一个窗口的外观或重置不会回写存储', () => {
  let writes = 0;
  const theme = createAppearanceController();
  const root = { dataset: {} as { theme?: string } };
  theme.initialize({ getItem: () => null, setItem: () => { writes++; } }, root);
  theme.receiveTheme('dark');
  assert.equal(root.dataset.theme, 'dark');
  theme.receiveTheme(null);
  assert.equal(root.dataset.theme, 'light');
  assert.equal(writes, 0);
});
