// 兼容已有脚本调用；新 npm 命令直接使用标准 CLI，不在仓库指定工具或缓存目录。
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const projectDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [command = 'dev', ...args] = process.argv.slice(2);
const executable = command === 'cargo' ? 'cargo' : process.execPath;
const argumentsList = command === 'cargo'
  ? args
  : [join(projectDirectory, 'node_modules', '@tauri-apps', 'cli', 'tauri.js'), command, ...args];
const child = spawn(executable, argumentsList, { cwd: projectDirectory, stdio: 'inherit' });

// 保留标准工具的失败状态，找不到工具时明确提示检查本机环境。
child.on('error', (error) => {
  console.error(`开发工具启动失败：${error.message}。请检查 PATH，或运行 npm run desktop:doctor。`);
  process.exitCode = 1;
});
// 把编译工具退出码传给调用方，不掩盖失败或中断。
child.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
