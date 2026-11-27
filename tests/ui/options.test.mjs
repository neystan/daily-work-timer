import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  parseOptions,
  resolveBrowserExecutable,
  resolveOutputRoot,
  validateOutputRoot,
  validateServerUrl,
} from './lib/options.mjs';

const projectDirectory = 'D:\\workspace\\timer';
const environment = {
  USERPROFILE: 'E:\\people\\tester',
  APPDATA: 'E:\\people\\tester\\AppData\\Roaming',
  LOCALAPPDATA: 'E:\\people\\tester\\AppData\\Local',
  SystemRoot: 'F:\\Windows',
  ProgramFiles: 'F:\\Program Files',
  'ProgramFiles(x86)': 'G:\\Program Files (x86)',
  ProgramData: 'F:\\ProgramData',
};

// 模拟尚未创建的输出目录，确保单元测试不读写真实用户目录。
function missingPath() {
  throw Object.assign(new Error('fixture does not exist'), { code: 'ENOENT' });
}

// 模拟普通目录或目录链接的最小文件信息，不创建任何夹具目录。
function directoryInformation(symbolicLink = false) {
  return {
    // 标识该夹具是否为链接，以验证父目录检查。
    isSymbolicLink() { return symbolicLink; },
    // 所有此类夹具均表示目录。
    isDirectory() { return true; },
  };
}

const pathOptions = { platform: 'win32', environment, lstat: missingPath, homeDirectory: environment.USERPROFILE };
const parseConfiguration = { projectDirectory, ...pathOptions };

// 默认参数使用本机服务和项目内产物目录，与进程当前目录无关。
test('默认参数以项目目录为基准', () => {
  assert.deepEqual(parseOptions([], environment, parseConfiguration), {
    url: 'http://127.0.0.1:5173/',
    browserPath: undefined,
    outputRoot: 'D:\\workspace\\timer\\artifacts\\ui-tests',
    timeoutMs: 180_000,
    help: false,
    preflight: false,
  });
});

// 环境变量提供默认值，命令行能够覆盖所有可配置位置。
test('命令行覆盖环境变量并支持等号形式', () => {
  const configuredEnvironment = {
    ...environment,
    DAILY_TIMER_UI_URL: 'http://localhost:4000',
    DAILY_TIMER_UI_BROWSER: 'F:\\old\\chrome.exe',
    DAILY_TIMER_UI_OUTPUT: 'old-output',
  };
  const defaults = parseOptions([], configuredEnvironment, parseConfiguration);
  assert.equal(defaults.url, 'http://localhost:4000/');
  assert.equal(defaults.browserPath, 'F:\\old\\chrome.exe');
  assert.equal(defaults.outputRoot, 'D:\\workspace\\timer\\old-output');
  const actual = parseOptions([
    '--url=http://[::1]:5174/', '--browser', 'G:\\browser\\chrome.exe',
    '--output=../ui-output', '--timeout-ms', '60000', '--preflight', '--help',
  ], configuredEnvironment, parseConfiguration);
  assert.equal(actual.url, 'http://[::1]:5174/');
  assert.equal(actual.browserPath, 'G:\\browser\\chrome.exe');
  assert.equal(actual.outputRoot, 'D:\\workspace\\ui-output');
  assert.equal(actual.timeoutMs, 60_000);
  assert.equal(actual.preflight, true);
  assert.equal(actual.help, true);
  assert.equal(parseOptions(['-h'], environment, parseConfiguration).help, true);
});

// 缺值或未知参数必须报错，避免误以为某个选项已经生效。
test('拒绝未知参数和缺失的选项值', () => {
  for (const argumentsList of [['--unknown'], ['--url'], ['--output='], ['--browser', '--preflight'], ['--help=true']]) {
    assert.throws(() => parseOptions(argumentsList, environment, parseConfiguration));
  }
});

// 只允许三种明确的环回主机，不扩大为内网或任意数字地址。
test('URL 只允许本机 HTTP 根地址', () => {
  for (const address of ['http://localhost', 'http://127.0.0.1:5173/', 'http://[::1]:5174']) {
    assert.equal(new URL(validateServerUrl(address)).pathname, '/');
  }
  for (const address of [
    'https://localhost:5173/', 'http://example.com/', 'http://192.168.1.1/',
    'http://127.1/', 'http://0x7f000001/', 'http://localhost./',
    'http://user:password@localhost/', 'http://localhost/path',
    'http://localhost/?', 'http://localhost/#', 'http://localhost/?native=true',
    'http://localhost/#native', 'tauri://localhost/', 'file:///app.html',
    'http://localhost:99999/', 'http://localhost/../',
  ]) {
    assert.throws(() => validateServerUrl(address), undefined, address);
  }
});

// 超时必须有界，防止无意设置毫秒小数、无限等待或过长运行。
test('超时拒绝无效值并保留合理边界', () => {
  for (const value of ['0', '-1', '999', '1.5', 'Infinity', '1800001']) {
    assert.throws(() => parseOptions([`--timeout-ms=${value}`], environment, parseConfiguration));
  }
  for (const value of ['1000', '180000']) {
    assert.equal(parseOptions([`--timeout-ms=${value}`], environment, parseConfiguration).timeoutMs, Number(value));
  }
});

// 显式路径错误不能被另一份浏览器悄悄掩盖。
test('浏览器显式路径优先且无效时不回退', () => {
  const checked = [];
  // 记录检查次序，同时模拟不存在的显式文件。
  const exists = (candidate) => { checked.push(candidate); return false; };
  assert.throws(() => resolveBrowserExecutable({
    explicitPath: 'H:\\custom\\chrome.exe', environment, platform: 'win32', exists,
  }), /指定的浏览器/);
  assert.deepEqual(checked, ['H:\\custom\\chrome.exe']);
  assert.equal(resolveBrowserExecutable({
    explicitPath: 'H:\\custom\\chrome.exe', environment, platform: 'win32',
    // 此路径代表已存在的单一浏览器文件。
    exists: (candidate) => candidate === 'H:\\custom\\chrome.exe',
  }), 'H:\\custom\\chrome.exe');
});

// 标准安装目录全部来自环境，不假设系统位于某个固定盘符。
test('浏览器支持不同盘符的安装位置和环境变量大小写', () => {
  const executable = 'G:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  assert.equal(resolveBrowserExecutable({
    environment: { programfiles: environment.ProgramFiles, 'PROGRAMFILES(X86)': environment['ProgramFiles(x86)'] },
    platform: 'win32',
    // 只让不同盘符上的 Edge 夹具存在。
    exists: (candidate) => candidate === executable,
  }), executable);
  const userChrome = 'E:\\people\\tester\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe';
  assert.equal(resolveBrowserExecutable({
    environment, platform: 'win32',
    // 模拟用户目录安装的 Chrome。
    exists: (candidate) => candidate === userChrome,
  }), userChrome);
});

// PATH 仅采用绝对目录，跳过空项和隐含的当前工作目录。
test('浏览器可以从 PATH 找到且不会采用相对目录', () => {
  const checked = [];
  const executable = 'H:\\browsers\\chrome.exe';
  assert.equal(resolveBrowserExecutable({
    environment: { Path: ';relative;"H:\\browsers"' }, platform: 'win32',
    // 收集 PATH 候选，并模拟 Chrome 文件。
    exists: (candidate) => { checked.push(candidate); return candidate === executable; },
  }), executable);
  assert.deepEqual(checked, ['H:\\browsers\\msedge.exe', executable]);
  assert.equal(resolveBrowserExecutable({
    environment: { PATH: '/opt/browsers:/usr/bin' }, platform: 'linux',
    // 模拟 Linux PATH 中的 Chromium。
    exists: (candidate) => candidate === '/opt/browsers/chromium',
  }), '/opt/browsers/chromium');
});

// 默认文件检查应拒绝目录，且缺少浏览器时给出手动指定方式。
test('浏览器默认检查拒绝目录且找不到时不下载', () => {
  assert.throws(() => resolveBrowserExecutable({ explicitPath: fileURLToPath(new URL('.', import.meta.url)) }), /不是文件/);
  const modulePath = fileURLToPath(import.meta.url);
  assert.equal(resolveBrowserExecutable({ explicitPath: modulePath }), modulePath);
  assert.throws(() => resolveBrowserExecutable({
    environment: {}, platform: 'win32',
    // 本夹具不提供任何已安装文件。
    exists: () => false,
  }), /不会下载浏览器/);
});

// 输出路径支持跨盘绝对位置和项目相对位置。
test('输出目录规范化相对路径与跨盘绝对路径', () => {
  assert.equal(resolveOutputRoot('artifacts/../ui-results', projectDirectory, pathOptions), 'D:\\workspace\\timer\\ui-results');
  assert.equal(resolveOutputRoot('H:\\scratch\\ui-results', projectDirectory, pathOptions), 'H:\\scratch\\ui-results');
  assert.equal(validateOutputRoot('d:\\WORKSPACE\\timer\\artifacts', projectDirectory, pathOptions), 'd:\\WORKSPACE\\timer\\artifacts');
});

// 盘根、项目根、用户根和真实应用数据目录均不能成为输出根。
test('输出目录拒绝保护目录及正式数据的任意子目录', () => {
  for (const output of [
    'D:\\', projectDirectory, 'd:\\WORKSPACE\\TIMER', environment.USERPROFILE,
    environment.APPDATA, environment.LOCALAPPDATA,
    path.win32.join(environment.APPDATA, 'com.dailyworktimer.desktop'),
    path.win32.join(environment.LOCALAPPDATA, 'com.dailyworktimer.desktop', 'nested'),
    'F:\\Windows\\Temp', 'F:\\Program Files\\ui-tests', 'G:\\Program Files (x86)\\ui-tests',
    'F:\\ProgramData\\ui-tests',
  ]) {
    assert.throws(() => validateOutputRoot(output, projectDirectory, pathOptions), undefined, output);
  }
  assert.equal(validateOutputRoot('F:\\Windows-extra\\ui', projectDirectory, pathOptions), 'F:\\Windows-extra\\ui');
  assert.equal(validateOutputRoot(path.win32.join(environment.APPDATA, 'com.dailyworktimer.desktop-test'), projectDirectory, pathOptions), path.win32.join(environment.APPDATA, 'com.dailyworktimer.desktop-test'));
});

// 根相对和盘符相对写法会依赖当前盘符，必须显式拒绝。
test('输出目录拒绝含糊的 Windows 路径', () => {
  for (const output of ['D:artifacts', '\\artifacts', '/artifacts', '']) {
    assert.throws(() => validateOutputRoot(output, projectDirectory, pathOptions));
  }
});

// Windows 特殊路径和尾缀别名不能绕过正式数据及系统目录的文本边界。
test('输出目录拒绝 Windows 设备路径和路径别名', () => {
  for (const output of [
    '\\\\?\\F:\\Windows\\ui', '\\\\.\\F:\\Windows\\ui',
    'F:\\Windows.\\ui', 'F:\\Windows \\ui',
    'H:\\scratch\\ui:stream', 'H:\\scratch\\bad?name',
    path.win32.join(environment.APPDATA, 'com.dailyworktimer.desktop ', 'ui'),
  ]) {
    assert.throws(() => validateOutputRoot(output, projectDirectory, pathOptions), undefined, output);
  }
});

// 检查整个祖先链，即使最终输出目录尚不存在，也不能穿过目录链接。
test('输出目录拒绝自身或父级的符号链接和目录联接', () => {
  for (const linkedPath of ['H:\\scratch\\ui', 'H:\\scratch']) {
    assert.throws(() => validateOutputRoot('H:\\scratch\\ui', projectDirectory, {
      ...pathOptions,
      // 用夹具模拟链接，其他祖先均为普通目录。
      lstat: (candidate) => directoryInformation(candidate === linkedPath),
    }), /符号链接或目录联接/);
  }
});

// 已有文件和不可检查的父目录不能被误当成可创建目录。
test('输出目录拒绝文件和无法检查的父目录', () => {
  assert.throws(() => validateOutputRoot('H:\\scratch\\ui', projectDirectory, {
    ...pathOptions,
    // 模拟父目录实际为普通文件。
    lstat: () => ({
      // 该文件不是链接。
      isSymbolicLink() { return false; },
      // 该夹具明确不是目录。
      isDirectory() { return false; },
    }),
  }), /普通目录/);
  assert.throws(() => validateOutputRoot('H:\\scratch\\ui', projectDirectory, {
    ...pathOptions,
    // 权限错误必须显式失败，不能按不存在处理。
    lstat: () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); },
  }), /无法安全检查/);
});
