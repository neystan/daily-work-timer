import { parseOptions, resolveBrowserExecutable } from '../tests/ui/lib/options.mjs';
import { preflight, runBrowserSuite } from '../tests/ui/lib/runtime.mjs';
import { runBrowserScenarios } from '../tests/ui/browser-scenarios.mjs';

const help = `手动浏览器界面检查（不接 CI，不启动桌面 .exe）
先运行 npm run dev，再运行 npm run test:ui。
  --url <地址>           本机 Vite 地址，默认 http://127.0.0.1:5173/
  --browser <文件>       指定已安装的 Edge/Chrome；未指定时自动查找
  --output <目录>        截图和报告根目录，默认 artifacts/ui-tests
  --timeout-ms <毫秒>    浏览器检查上限，最大及默认 180000
  --preflight            仅检查服务和浏览器位置，不启动浏览器
  --help                 显示帮助
也可设置 DAILY_TIMER_UI_URL、DAILY_TIMER_UI_BROWSER、DAILY_TIMER_UI_OUTPUT。
预检和退出清理各有短超时。每次使用全新浏览器配置目录，结束后清理，仅保留截图和 results.json。`;

try {
  if (process.argv.includes('--help') || process.argv.includes('-h')) console.log(help);
  else {
    const options = parseOptions(process.argv.slice(2));
    options.browserPath = resolveBrowserExecutable({ explicitPath: options.browserPath });
    if (options.preflight) {
      await preflight(options);
      console.log(`入口检查通过：${options.url}\n浏览器：${options.browserPath}\n未启动浏览器，未创建测试数据。`);
    } else {
      const { exitCode, report } = await runBrowserSuite(options, runBrowserScenarios);
      process.exitCode = exitCode;
      console.log(JSON.stringify({ output: report.output, ...report.summary, exitCode, fatal: report.fatal, cleanupErrors: report.cleanupErrors }));
    }
  }
} catch (error) { console.error(error.stack ?? String(error)); process.exitCode = 1; }
