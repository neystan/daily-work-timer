import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDesktopEnvironment } from './lib/desktop-environment.mjs';

const projectDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const result = checkDesktopEnvironment({ projectDirectory });
if (result.ok) {
  console.log(`桌面开发环境就绪（Node.js ${result.versions.node} / Rust ${result.versions.rustc} / Cargo ${result.versions.cargo}）。`);
} else {
  console.error(`桌面开发环境检查未通过：\n${result.errors.map((message) => `- ${message}`).join('\n')}`);
  process.exitCode = 1;
}
