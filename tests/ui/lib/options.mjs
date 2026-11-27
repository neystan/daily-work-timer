import { lstatSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultProjectDirectory = fileURLToPath(new URL('../../../', import.meta.url));
const defaultTimeoutMs = 180_000;
const maximumTimeoutMs = 180_000;

// 按目标平台读取环境变量，兼容 Windows 环境变量名称的大小写。
function environmentValue(environment, name, platform) {
  if (platform !== 'win32') return environment[name];
  const key = Object.keys(environment).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : environment[key];
}

// 验证目标始终是没有额外路由或认证信息的本机 HTTP 开发服务。
export function validateServerUrl(value) {
  const input = String(value).trim();
  if (!/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/i.test(input)) {
    throw new Error('--url 只允许 localhost、127.0.0.1 或 [::1] 的 HTTP 根地址，不能包含凭据、查询或片段。');
  }
  try {
    return new URL(input).href;
  } catch {
    throw new Error('--url 不是有效的本机 HTTP 地址。');
  }
}

// 解析手动 UI 检查参数；目录以项目为基准，不受终端工作目录影响。
export function parseOptions(argv, environment = process.env, { projectDirectory = defaultProjectDirectory, ...pathOptions } = {}) {
  const values = {
    url: environment.DAILY_TIMER_UI_URL || 'http://127.0.0.1:5173/',
    browserPath: environment.DAILY_TIMER_UI_BROWSER || undefined,
    outputRoot: environment.DAILY_TIMER_UI_OUTPUT || undefined,
    timeoutMs: String(defaultTimeoutMs),
    help: false,
    preflight: false,
  };
  const valueOptions = new Map([
    ['--url', 'url'],
    ['--browser', 'browserPath'],
    ['--output', 'outputRoot'],
    ['--timeout-ms', 'timeoutMs'],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') {
      values.help = true;
      continue;
    }
    if (argument === '--preflight') {
      values.preflight = true;
      continue;
    }
    const separator = argument.indexOf('=');
    const name = separator < 0 ? argument : argument.slice(0, separator);
    const field = valueOptions.get(name);
    if (!field) throw new Error(`未知参数：${name}。使用 --help 查看用法。`);
    const value = separator < 0 ? argv[++index] : argument.slice(separator + 1);
    if (value === undefined || value.trim() === '' || value.startsWith('--')) {
      throw new Error(`${name} 需要一个非空值。`);
    }
    values[field] = value;
  }
  if (!/^\d+$/.test(values.timeoutMs)) throw new Error('--timeout-ms 必须是正整数。');
  const timeoutMs = Number(values.timeoutMs);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > maximumTimeoutMs) {
    throw new Error(`--timeout-ms 必须在 1000 至 ${maximumTimeoutMs} 毫秒之间。`);
  }
  return {
    ...values,
    url: validateServerUrl(values.url),
    outputRoot: resolveOutputRoot(values.outputRoot, projectDirectory, { ...pathOptions, environment }),
    timeoutMs,
  };
}

// 只将实际文件视为可执行候选，目录和无法读取的路径均不采用。
function isExecutableFile(candidate) {
  try {
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

// 优先采用显式浏览器，再检查标准安装目录和 PATH；不会下载或安装浏览器。
export function resolveBrowserExecutable({
  explicitPath,
  environment = process.env,
  platform = process.platform,
  exists = isExecutableFile,
} = {}) {
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  if (explicitPath !== undefined) {
    if (typeof explicitPath !== 'string' || explicitPath.trim() === '') throw new Error('--browser 需要浏览器可执行文件路径。');
    const candidate = pathApi.resolve(explicitPath);
    if (!exists(candidate)) throw new Error(`指定的浏览器可执行文件不存在或不是文件：${candidate}`);
    return candidate;
  }
  const candidates = [];
  if (platform === 'win32') {
    const installationRoots = ['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA']
      .map((name) => environmentValue(environment, name, platform))
      .filter((value) => typeof value === 'string' && pathApi.isAbsolute(value));
    for (const browser of ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe']) {
      for (const directory of installationRoots) candidates.push(pathApi.join(directory, browser));
    }
  }
  const executableNames = platform === 'win32'
    ? ['msedge.exe', 'chrome.exe']
    : ['microsoft-edge', 'microsoft-edge-stable', 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
  const searchPath = environmentValue(environment, 'PATH', platform) || '';
  for (const item of searchPath.split(pathApi.delimiter)) {
    const directory = item.replace(/^"|"$/g, '');
    if (!pathApi.isAbsolute(directory)) continue;
    for (const name of executableNames) candidates.push(pathApi.join(directory, name));
  }
  const executable = [...new Set(candidates)].find((candidate) => exists(candidate));
  if (!executable) throw new Error('未找到本机 Edge 或 Chrome。请通过 --browser 或 DAILY_TIMER_UI_BROWSER 指定已安装的浏览器可执行文件；此脚本不会下载浏览器。');
  return pathApi.resolve(executable);
}

// 以目录边界比较路径，避免相似名称绕过受保护目录限制。
function isWithin(candidate, root, pathApi, platform) {
  const comparableCandidate = platform === 'win32' ? candidate.toLowerCase() : candidate;
  const comparableRoot = platform === 'win32' ? root.toLowerCase() : root;
  const relative = pathApi.relative(comparableRoot, comparableCandidate);
  return relative === '' || (!relative.startsWith(`..${pathApi.sep}`) && relative !== '..' && !pathApi.isAbsolute(relative));
}

// 拒绝 Windows 盘符相对路径与根相对路径，避免路径依赖当前盘或盘符工作目录。
function absoluteOutputPath(value, projectDirectory, pathApi, platform) {
  if (typeof value !== 'string' || value.trim() === '') throw new Error('UI 输出目录不能为空。');
  if (platform === 'win32' && (/^[a-z]:(?![\\/])/i.test(value) || /^[\\/](?![\\/])/.test(value))) {
    throw new Error('UI 输出目录必须是完整绝对路径或相对于项目的路径。');
  }
  if (platform === 'win32') {
    const withoutDrive = value.replace(/^[a-z]:/i, '');
    const components = withoutDrive.split(/[\\/]+/);
    if (/[<>:"|?*\x00-\x1f]/.test(withoutDrive)
      || components.some((component) => component !== '.' && component !== '..' && /[. ]$/.test(component))) {
      throw new Error('UI 输出目录不能包含 Windows 设备路径、数据流、非法字符或尾随点和空格。');
    }
  }
  return pathApi.resolve(projectDirectory, value);
}

// 验证输出目录及其父目录，不创建目录，也不删除任何已有数据。
export function validateOutputRoot(root, projectDirectory = defaultProjectDirectory, {
  environment = process.env,
  platform = process.platform,
  lstat = lstatSync,
  homeDirectory = homedir(),
} = {}) {
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const projectRoot = pathApi.resolve(projectDirectory);
  const outputRoot = absoluteOutputPath(root, projectRoot, pathApi, platform);
  const exactProtected = [projectRoot, pathApi.parse(outputRoot).root];
  const treeProtected = [];
  const rootNames = platform === 'win32'
    ? ['USERPROFILE', 'APPDATA', 'LOCALAPPDATA']
    : ['HOME'];
  for (const name of rootNames) {
    const value = environmentValue(environment, name, platform);
    if (value && pathApi.isAbsolute(value)) exactProtected.push(pathApi.resolve(value));
  }
  if (homeDirectory && pathApi.isAbsolute(homeDirectory)) exactProtected.push(pathApi.resolve(homeDirectory));
  if (platform === 'win32') {
    for (const name of ['SystemRoot', 'WINDIR', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'ProgramData']) {
      const value = environmentValue(environment, name, platform);
      if (value && pathApi.isAbsolute(value)) treeProtected.push(pathApi.resolve(value));
    }
    for (const name of ['APPDATA', 'LOCALAPPDATA']) {
      const value = environmentValue(environment, name, platform);
      if (value && pathApi.isAbsolute(value)) treeProtected.push(pathApi.join(value, 'com.dailyworktimer.desktop'));
    }
  } else {
    treeProtected.push('/bin', '/boot', '/dev', '/etc', '/lib', '/lib64', '/proc', '/root', '/sbin', '/sys', '/usr', '/System', '/Library');
  }
  if (exactProtected.some((protectedRoot) => isWithin(outputRoot, protectedRoot, pathApi, platform) && isWithin(protectedRoot, outputRoot, pathApi, platform))) {
    throw new Error('UI 输出目录不能是盘根、项目根、用户根或 AppData 根目录。');
  }
  if (treeProtected.some((protectedRoot) => isWithin(outputRoot, protectedRoot, pathApi, platform))) {
    throw new Error('UI 输出目录不能位于正式应用数据目录或系统目录内。');
  }
  let ancestor = outputRoot;
  while (true) {
    let information;
    try {
      information = lstat(ancestor);
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`无法安全检查 UI 输出目录：${ancestor}`, { cause: error });
    }
    if (information && (information.isSymbolicLink() || !information.isDirectory())) {
      throw new Error(`UI 输出目录及其父目录必须是普通目录，不能经过符号链接或目录联接：${ancestor}`);
    }
    const parent = pathApi.dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  return outputRoot;
}

// 将显式或默认产物路径固定在项目下，并在使用之前统一执行安全检查。
export function resolveOutputRoot(value, projectDirectory = defaultProjectDirectory, options = {}) {
  return validateOutputRoot(value ?? 'artifacts/ui-tests', projectDirectory, options);
}
