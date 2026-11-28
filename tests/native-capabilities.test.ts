import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('窗口桥接使用的原生命令均登记并授予本地窗口调用权限', () => {
  const bridge = readFileSync(new URL('../src/lib/native.ts', import.meta.url), 'utf8');
  const manifest = readFileSync(new URL('../src-tauri/build.rs', import.meta.url), 'utf8');
  const capability = JSON.parse(readFileSync(new URL('../src-tauri/capabilities/default.json', import.meta.url), 'utf8')) as { local: boolean; windows: string[]; permissions: string[] };
  const commands = new Set([...bridge.matchAll(/['"](native_[a-z_]+)['"]/g)].map((match) => match[1]));
  assert.ok(commands.size >= 9, '实际读取窗口桥接中的命令');
  assert.equal(capability.local, true);
  assert.deepEqual(capability.windows, ['main']);
  for (const command of commands) {
    assert.ok(manifest.includes(`"${command}"`), `构建清单登记 ${command}`);
    assert.ok(capability.permissions.includes(`allow-${command.replaceAll('_', '-')}`), `本地窗口允许 ${command}`);
  }
});
