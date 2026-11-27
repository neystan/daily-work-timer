import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { afterEach } from 'node:test';
import { checkDesktopEnvironment, parseReleaseVersion, readDesktopRequirements } from '../scripts/lib/desktop-environment.mjs';

const fixtureDirectories: string[] = [];

// 每个用例都清理独立配置夹具，避免改动真实项目或用户工具链。
afterEach(() => {
  for (const directory of fixtureDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

// 在任意临时路径构造最小项目，用不同版本证明检测要求来自配置。
function projectFixture(nodeRange = '>=24.13.0 <25', rustVersion = '1.100.0') {
  const directory = mkdtempSync(join(tmpdir(), 'desktop-env-'));
  fixtureDirectories.push(directory);
  mkdirSync(join(directory, 'src-tauri'));
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ engines: { node: nodeRange } }));
  writeFileSync(join(directory, 'src-tauri', 'Cargo.toml'), `[package]\nname = "fixture"\nrust-version = "${rustVersion}"\n\n[dependencies]\nrust-version = "0.0.1"\n`);
  return directory;
}

// 提供可识别的稳定工具版本，使每个用例只改变关注的前置条件。
function readyCommand(command: string) {
  return { status: 0, stdout: `${command} 1.100.0 (123456789 2026-11-20)\n` };
}

test('版本要求读取指定项目位置，并只采用 Cargo 的 package 段', () => {
  const requirements = readDesktopRequirements(projectFixture('>=24.14.1 <26', '1.101'));
  assert.equal(requirements.nodeRange, '>=24.14.1 <26');
  assert.deepEqual(requirements.nodeMinimum, [24, 14, 1]);
  assert.deepEqual(requirements.nodeMaximum, [26, 0, 0]);
  assert.equal(requirements.rustVersion, '1.101.0');
});

test('缺少 Cargo 时给出 PATH 和标准 Rust 目录指引，并保留不同盘符的用户环境', () => {
  const environment = {
    PATH: 'Z:\\Toolchains\\cargo\\bin;C:\\Windows\\System32',
    CARGO_HOME: 'Z:\\Toolchains\\cargo',
    RUSTUP_HOME: 'Y:\\Rust\\rustup',
    CARGO_TARGET_DIR: 'X:\\Build cache',
    TEMP: 'W:\\Temporary',
    RUSTUP_AUTO_INSTALL: '1',
  };
  const original = { ...environment };
  const calls: string[] = [];
  const projectDirectory = projectFixture();
  const result = checkDesktopEnvironment({
    projectDirectory, platform: 'win32', nodeVersion: 'v24.13.0', environment,
    runCommand: (command, args, options) => {
      calls.push(command);
      assert.deepEqual(args, ['--version']);
      assert.equal(options.cwd, projectDirectory);
      assert.deepEqual(options.env, { ...original, RUSTUP_AUTO_INSTALL: '0' });
      assert.ok(options.timeout > 0 && options.timeout <= 10_000);
      assert.equal(options.windowsHide, true);
      return command === 'cargo'
        ? { status: null, error: Object.assign(new Error('not found'), { code: 'ENOENT' }) }
        : readyCommand(command);
    },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(calls, ['rustc', 'cargo']);
  assert.match(result.errors.join('\n'), /PATH 中找到 cargo/);
  assert.match(result.errors.join('\n'), /%USERPROFILE%\\.cargo\\bin/);
  assert.match(result.errors.join('\n'), /CARGO_HOME、RUSTUP_HOME/);
  assert.deepEqual(environment, original);
});

test('Node 下界、补丁版本与主版本上界都按项目配置验证', () => {
  const projectDirectory = projectFixture('>=24.14.1 <25');
  for (const [nodeVersion, expected] of [['v24.14.0', false], ['v24.14.1', true], ['v24.99.0', true], ['v25.0.0', false]] as const) {
    const result = checkDesktopEnvironment({ projectDirectory, platform: 'win32', nodeVersion, runCommand: readyCommand });
    assert.equal(result.ok, expected, nodeVersion);
    if (!expected) assert.match(result.errors.join('\n'), />=24.14.1 <25/);
  }
});

test('Rust 与 Cargo 分别检查最低版本，数字 1.100 大于 1.99', () => {
  const projectDirectory = projectFixture();
  const ready = checkDesktopEnvironment({ projectDirectory, platform: 'win32', nodeVersion: 'v24.13.0', runCommand: readyCommand });
  assert.equal(ready.ok, true);
  for (const outdatedTool of ['rustc', 'cargo']) {
    const result = checkDesktopEnvironment({
      projectDirectory, platform: 'win32', nodeVersion: 'v24.13.0',
      runCommand: (command) => command === outdatedTool
        ? { status: 0, stdout: `${command} 1.99.0 (123456789 2026-11-20)` }
        : readyCommand(command),
    });
    assert.equal(result.ok, false);
    assert.match(result.errors.join('\n'), new RegExp(`${outdatedTool} 1\\.99\\.0.*1\\.100\\.0`));
  }
});

test('配置提高 Rust 要求后，已有工具链会重新判为过低', () => {
  const result = checkDesktopEnvironment({
    projectDirectory: projectFixture('>=24.13.0 <25', '1.101.0'),
    platform: 'win32', nodeVersion: 'v24.13.0', runCommand: readyCommand,
  });
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /rustc 1\.100\.0.*1\.101\.0/);
  assert.match(result.errors.join('\n'), /cargo 1\.100\.0.*1\.101\.0/);
});

test('超时及已安装 rustup 但缺少工具链时，都以有限诊断结束', () => {
  const result = checkDesktopEnvironment({
    projectDirectory: projectFixture(), platform: 'win32', nodeVersion: 'v24.13.0',
    runCommand: (command) => command === 'rustc'
      ? { status: null, error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) }
      : { status: 1, stderr: 'no default toolchain configured' },
  });
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /rustc --version 在 5 秒内未完成/);
  assert.match(result.errors.join('\n'), /cargo 无法启动.*本检查不会自动安装/);
});

test('预发布版本和其他工具的版本输出不能被误判为稳定 Rust', () => {
  assert.deepEqual(parseReleaseVersion('v24.13.0'), [24, 13, 0]);
  assert.equal(parseReleaseVersion('24.13.0-rc.1'), null);
  const projectDirectory = projectFixture();
  for (const stdout of ['rustc 1.101.0-nightly (abc 2026-11-20)', 'rustup 1.100.0', 'not a version']) {
    const result = checkDesktopEnvironment({
      projectDirectory, platform: 'win32', nodeVersion: 'v24.13.0',
      runCommand: (command) => command === 'rustc' ? { status: 0, stdout } : readyCommand(command),
    });
    assert.equal(result.ok, false);
    assert.match(result.errors.join('\n'), /无法识别 rustc 的稳定版本/);
  }
});

test('不支持的平台及缺失版本声明在启动外部工具前停止', () => {
  const projectDirectory = projectFixture();
  const unsupported = checkDesktopEnvironment({
    projectDirectory, platform: 'linux', runCommand: () => assert.fail('不应执行外部命令'),
  });
  assert.match(unsupported.errors.join('\n'), /仅支持 Windows/);
  writeFileSync(join(projectDirectory, 'package.json'), '{}');
  const invalidConfig = checkDesktopEnvironment({
    projectDirectory, platform: 'win32', runCommand: () => assert.fail('不应执行外部命令'),
  });
  assert.equal(invalidConfig.ok, false);
  assert.match(invalidConfig.errors.join('\n'), /engines.node/);
});
