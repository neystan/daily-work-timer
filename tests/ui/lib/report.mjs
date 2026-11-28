// 任何断言、运行时、清理或报告错误都不能被当成检查成功。
export function reportExitCode(report, expectedChecks = 12) {
  return report.fatal || report.reportError || report.transportError || report.browserErrors.length || report.cleanupErrors.length
    || report.checks.length !== expectedChecks || report.checks.some((check) => !check.passed) ? 1 : 0;
}
