import assert from 'node:assert/strict';
import test from 'node:test';
import { displayDataPath, timeZoneOptionLabel } from '../src/lib/settings-presentation.ts';

test('Windows 长驱动器路径显示普通地址，中文、空格和百分号原样保留', () => {
  assert.equal(displayDataPath('\\\\?\\C:\\Users\\秋\\我的 数据\\每日计时器.sqlite3'), 'C:\\Users\\秋\\我的 数据\\每日计时器.sqlite3');
  assert.equal(displayDataPath('\\\\?\\f:\\计时%20资料\\记录.sqlite3'), 'f:\\计时%20资料\\记录.sqlite3');
  assert.equal(displayDataPath('C:\\Users\\秋\\记录.sqlite3'), 'C:\\Users\\秋\\记录.sqlite3');
});

test('仅转换完整的长 UNC 路径，不把设备路径或其他文本误当作文件地址', () => {
  assert.equal(displayDataPath('\\\\?\\UNC\\服务器\\共享 数据\\记录.sqlite3'), '\\\\服务器\\共享 数据\\记录.sqlite3');
  assert.equal(displayDataPath('\\\\?\\unc\\server\\share'), '\\\\server\\share');
  for (const value of ['', '  ', '\\\\server\\share\\文件', '\\\\?\\Volume{123}\\记录', '\\\\?\\UNC\\server', '备注 \\\\?\\C:\\记录']) {
    assert.equal(displayDataPath(value), value);
  }
});

test('UTC 与北京时间显示完整正偏移，不受电脑当前时区影响', () => {
  const winter = Date.parse('2026-01-15T12:00:00Z');
  assert.equal(timeZoneOptionLabel('UTC', winter), '(UTC+00:00) 协调世界时');
  assert.equal(timeZoneOptionLabel('Asia/Shanghai', winter), '(UTC+08:00) 北京 · Asia/Shanghai');
});

test('时区选项按目标日期处理纽约夏令时及半小时、45分钟偏移', () => {
  const winter = Date.parse('2026-01-15T12:00:00Z');
  const summer = Date.parse('2026-07-15T12:00:00Z');
  assert.equal(timeZoneOptionLabel('America/New_York', winter), '(UTC-05:00) 纽约 · America/New_York');
  assert.equal(timeZoneOptionLabel('America/New_York', summer), '(UTC-04:00) 纽约 · America/New_York');
  assert.match(timeZoneOptionLabel('Asia/Kolkata', winter), /^\(UTC\+05:30\) /);
  assert.match(timeZoneOptionLabel('Asia/Kathmandu', winter), /^\(UTC\+05:45\) /);
});
