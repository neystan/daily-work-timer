import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const commandTimeout = 5_000;
const rustPathHelp = '请将 Cargo 的 bin 目录加入 PATH（默认 %USERPROFILE%\\.cargo\\bin；自定义目录使用 %CARGO_HOME%\\bin）。自定义安装还需将 CARGO_HOME、RUSTUP_HOME 设为实际目录，再重新打开终端。';

/** @typedef {{ status: number | null, stdout?: string, stderr?: string, error?: NodeJS.ErrnoException }} VersionCommandResult */
/** @typedef {{ cwd: string, env: NodeJS.ProcessEnv, encoding: 'utf8', timeout: number, maxBuffer: number, windowsHide: boolean }} VersionCommandOptions */
/** @typedef {(command: string, args: string[], options: VersionCommandOptions) => VersionCommandResult} VersionCommand */

/** 将明确的发布版本转成可比较的数字，拒绝缺失补丁号及预发布版本。 */
export function parseReleaseVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(value.trim());
  return match ? match.slice(1).map(Number) : null;
}

/** 按主、次、补丁号逐段比较，避免把 1.100 错判成小于 1.99。 */
function compareVersions(actual, required) {
  for (let index = 0; index < 3; index++) {
    if (actual[index] !== required[index]) return actual[index] - required[index];
  }
  return 0;
}

/** 从项目的单一配置来源读取要求；不接受未实现的 Node 范围表达式。 */
export function readDesktopRequirements(projectDirectory) {
  const packageJson = JSON.parse(readFileSync(join(projectDirectory, 'package.json'), 'utf8'));
  const nodeRange = packageJson.engines?.node;
  const nodeMatch = typeof nodeRange === 'string'
    ? /^>=(\d+\.\d+\.\d+)\s+<(\d+)(?:\.(\d+)(?:\.(\d+))?)?$/.exec(nodeRange.trim())
    : null;
  if (!nodeMatch) throw new Error('package.json 的 engines.node 需要明确的最低版本和上界，例如 >=24.13.0 <25。');

  const cargoToml = readFileSync(join(projectDirectory, 'src-tauri', 'Cargo.toml'), 'utf8');
  const packageSection = /^\[package\]\s*$([\s\S]*?)(?=^\s*\[|$(?![\s\S]))/m.exec(cargoToml)?.[1];
  const rustMatch = packageSection && /^\s*rust-version\s*=\s*["'](\d+\.\d+(?:\.\d+)?)["']\s*(?:#.*)?$/m.exec(packageSection);
  if (!rustMatch) throw new Error('src-tauri/Cargo.toml 的 [package] 缺少有效的 rust-version。');
  const rustMinimum = rustMatch[1].split('.').map(Number);
  if (rustMinimum.length === 2) rustMinimum.push(0);

  return {
    nodeRange,
    nodeMinimum: parseReleaseVersion(nodeMatch[1]),
    nodeMaximum: [Number(nodeMatch[2]), Number(nodeMatch[3] ?? 0), Number(nodeMatch[4] ?? 0)],
    rustMinimum,
    rustVersion: rustMinimum.join('.'),
  };
}

/** 提取指定工具的稳定版本，拒绝 rustup 输出或 nightly 冒充稳定工具链。 */
function readToolVersion(command, output) {
  const match = new RegExp(`^${command} (\\d+\\.\\d+\\.\\d+)(?=\\s|$)`).exec(output.trim());
  return match ? parseReleaseVersion(match[1]) : null;
}

/**
 * 检查当前 Windows 开发前置条件，返回诊断且不安装工具或修改用户配置。
 * @param {{ projectDirectory: string, platform?: string, nodeVersion?: string, environment?: NodeJS.ProcessEnv, runCommand?: VersionCommand }} options
 */
export function checkDesktopEnvironment({
  projectDirectory,
  platform = process.platform,
  nodeVersion = process.version,
  environment = process.env,
  runCommand = spawnSync,
}) {
  const errors = [];
  const versions = { node: nodeVersion.replace(/^v/, ''), rustc: null, cargo: null };
  if (platform !== 'win32') {
    return { ok: false, errors: ['当前桌面开发仅支持 Windows。浏览器预览可运行 npm run dev。'], versions };
  }

  let requirements;
  try {
    requirements = readDesktopRequirements(projectDirectory);
  } catch (error) {
    return { ok: false, errors: [`无法读取桌面开发版本要求：${error.message}`], versions };
  }

  const node = parseReleaseVersion(nodeVersion);
  if (!node || compareVersions(node, requirements.nodeMinimum) < 0 || compareVersions(node, requirements.nodeMaximum) >= 0) {
    errors.push(`当前 Node.js ${versions.node} 不符合 package.json 要求 ${requirements.nodeRange}。请安装符合要求的 Node.js，并确保 PATH 优先使用该版本，再重新打开终端。`);
  }

  for (const command of ['rustc', 'cargo']) {
    const result = runCommand(command, ['--version'], {
      cwd: projectDirectory,
      env: { ...environment, RUSTUP_AUTO_INSTALL: '0' },
      encoding: 'utf8',
      timeout: commandTimeout,
      maxBuffer: 64 * 1024,
      windowsHide: true,
    });
    if (result.error?.code === 'ENOENT') {
      errors.push(`未在当前 PATH 中找到 ${command}。需要 Rust ${requirements.rustVersion} 或更新的稳定工具链。`);
      continue;
    }
    if (result.error?.code === 'ETIMEDOUT') {
      errors.push(`${command} --version 在 ${commandTimeout / 1_000} 秒内未完成，请检查当前 PATH 和 Rust 工具链配置。`);
      continue;
    }
    if (result.error || result.status !== 0) {
      const detail = String(result.stderr || result.error?.message || `退出码 ${result.status}`).trim().slice(0, 500);
      errors.push(`${command} 无法启动：${detail}。请确认已安装 Rust ${requirements.rustVersion} 或更新的稳定工具链；本检查不会自动安装。`);
      continue;
    }
    const version = readToolVersion(command, result.stdout || '');
    if (!version) {
      errors.push(`无法识别 ${command} 的稳定版本：${String(result.stdout || '').trim().slice(0, 200)}。需要 Rust ${requirements.rustVersion} 或更新的稳定工具链。`);
      continue;
    }
    versions[command] = version.join('.');
    if (compareVersions(version, requirements.rustMinimum) < 0) {
      errors.push(`当前 ${command} ${versions[command]} 低于 src-tauri/Cargo.toml 要求 ${requirements.rustVersion}，请更新到符合要求的稳定工具链。`);
    }
  }
  if (errors.some((message) => /rustc|cargo/.test(message))) errors.push(rustPathHelp);
  return { ok: errors.length === 0, errors, versions };
}
