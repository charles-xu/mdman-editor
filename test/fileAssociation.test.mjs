/**
 * 按文件关联解析打开命令（`src/extension/fileAssociation.ts`）。
 *
 * ── 为什么形状要单独测 ──
 *
 * 这个仓库在「打开器命令形状」上已经出过两次真 bug：`cmd.exe /c start "" "<path>"`
 * 因为 Node 把引号转义成 `\"` 而静默失败；`explorer.exe <path>` 在逗号后无空格的
 * 路径上 3/3 失败。两次都不是逻辑错，是**命令行形状**错。
 *
 * 这次要把启动命令从 Shell 交接换成「关联里那个 exe」，同样是形状问题，而且比前两次
 * 更危险：形状错会变成「打不开文件」而不是「慢一点」。所以下面把关联的真实形状
 * 逐条钉死，并专门覆盖**不能识别时必须返回 null**（调用方据此退回 rundll32）。
 *
 * 这里只测纯函数 `parseOpenCommand`；`resolveOpenCommand` 依赖真实注册表，属于
 * 环境相关，不在这里断言（它读不到时同样返回落，不会抛）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { parseOpenCommand } = await import('../dist/test/fileAssociation.js');

const WINWORD = 'C:\\Program Files\\Microsoft Office\\Root\\Office16\\WINWORD.EXE';
const DOCX = 'C:\\Users\\me\\导出结果.docx';

test('本机关联的真实形状：丢掉 /o "%u"，保留 /n 与文件', () => {
  const cmd = `"${WINWORD}" /n "%1" /o "%u"`;
  const r = parseOpenCommand(cmd, DOCX);
  assert.deepEqual(r, { exe: WINWORD, args: ['/n', DOCX] });
});

test('没有 %u 时参数原样保留', () => {
  const cmd = `"${WINWORD}" /n "%1"`;
  assert.deepEqual(parseOpenCommand(cmd, DOCX), { exe: WINWORD, args: ['/n', DOCX] });
});

test('exe 不带引号也能拆', () => {
  const r = parseOpenCommand('notepad.exe %1', DOCX);
  assert.deepEqual(r, { exe: 'notepad.exe', args: [DOCX] });
});

test('命令行里没有 %1 时补上文件路径（否则打不开）', () => {
  const r = parseOpenCommand('"C:\\Tools\\viewer.exe" --open', DOCX);
  assert.deepEqual(r, { exe: 'C:\\Tools\\viewer.exe', args: ['--open', DOCX] });
});

test('带空格的环境变量会展开', () => {
  const prev = process.env.SystemRoot;
  process.env.SystemRoot = 'C:\\Windows';
  try {
    const r = parseOpenCommand('"%SystemRoot%\\notepad.exe" "%1"', DOCX);
    assert.deepEqual(r, { exe: 'C:\\Windows\\notepad.exe', args: [DOCX] });
  } finally {
    if (prev === undefined) delete process.env.SystemRoot;
    else process.env.SystemRoot = prev;
  }
});

test('WPS 形状：路径带空格、参数是 /t', () => {
  const cmd = '"C:\\Program Files\\WPS Office\\11.1\\office6\\wps.exe" /t "%1"';
  const r = parseOpenCommand(cmd, DOCX);
  assert.deepEqual(r, { exe: 'C:\\Program Files\\WPS Office\\11.1\\office6\\wps.exe', args: ['/t', DOCX] });
});

test('%u 单独出现（前面没有开关）也能丢掉', () => {
  const r = parseOpenCommand(`"${WINWORD}" "%1" "%u"`, DOCX);
  assert.deepEqual(r, { exe: WINWORD, args: [DOCX] });
});

test('空命令 / 引号不闭合 → null（调用方退回 rundll32）', () => {
  assert.equal(parseOpenCommand('', DOCX), null);
  assert.equal(parseOpenCommand('   ', DOCX), null);
  assert.equal(parseOpenCommand('"C:\\a\\b.exe /n %1', DOCX), null);
});

test('会被拒绝的形状里不能夹带未经检查的副作用', () => {
  // 只有程序 + 文件、没有别的参数时，输出必须是干净的
  const r = parseOpenCommand(`"${WINWORD}" "%1"`, DOCX);
  assert.deepEqual(r, { exe: WINWORD, args: [DOCX] });
});

test('Chromium --single-argument：去掉开关，带空格的路径交给普通 argv 解引号', () => {
  const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const target = 'D:\\文档\\临时\\O3U Discussion.html';
  for (const command of [
    `"${CHROME}" --single-argument %1`,
    `"${CHROME}" --single-argument "%1"`,
  ]) {
    const r = parseOpenCommand(command, target);
    assert.deepEqual(r, { exe: CHROME, args: [target] });
  }
});
