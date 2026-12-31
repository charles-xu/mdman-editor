/**
 * 「用系统默认程序打开本地文件」的命令构造。
 *
 * 这个功能两次失败**都不是逻辑错，是命令形状错**，所以这里钉的是形状：
 *
 *  1) `vscode.env.openExternal(fileUri)`：VS Code 主进程里那次 shell 调用是
 *     detach 的（失败只以「一个系统错误」模态框出现，调用方看不到），而且传进去
 *     的是百分号编码 URI。所以本地文件绝不能走它。
 *  2) `cmd.exe /c start "" "<path>"`：Node 默认把参数转义成 `\"<path>\"`，而
 *     `cmd.exe` 不认 `\"` 是引号（cmd 的转义符是 `^`），命令行被拆错、`start`
 *     拿不到路径。**症状正是「没出错也没打开，纯静默」**：spawn 成功、退出码
 *     没有信号，只看 spawn 事件的判据于是完全不报警。
 *
 * 实测表（Windows 10 本机；判据是「.txt 关联 notepad，数 notepad 进程」，与
 * 自制关联脚本无关——自制关联会引入它自己的 cmd 解析，曾给出 1/3、2/3 的假信号）：
 *
 *   打开器                        纯路径  有空格&(1)   a,b（逗号无空格）  a#b%c
 *   cmd /c start "" "<path>"       0/2     0/2          0/2                0/2
 *   explorer.exe <纯路径>          2/2     2/2          **0/2**            2/2
 *   rundll32 url.dll,… <纯路径>    2/2     2/2          2/2                2/2
 *   powershell Start-Process       2/2     2/2          2/2                2/2
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { osOpenCommand, osOpenCommands } = await import('../dist/test/openExternal.js');

const WIN = 'C:\\example\\示例.docx';

test('Windows：走 rundll32 FileProtocolHandler，路径是独立 argv', () => {
  const cmd = osOpenCommand(WIN, 'win32');
  assert.equal(cmd.cmd, 'rundll32.exe');
  assert.deepEqual(cmd.args, ['url.dll,FileProtocolHandler', WIN]);
  // 路径必须是**独立的 argv 元素且不带引号**：由 Node 自己加引号才是对的。
  // 一旦我们自己再套一层引号，就回到 `\"…\"` 那个 cmd 不认的形状上。
  assert.equal(cmd.args[1], WIN, '路径必须原样作为独立参数传递');
});

test('Windows：绝不走 cmd.exe / start', () => {
  const cmd = osOpenCommand(WIN, 'win32');
  const line = [cmd.cmd, ...cmd.args].join(' ');
  // 这两条是本次 bug 的根因，任何一条回归都会让「打开文件」再次静默失败。
  assert.doesNotMatch(cmd.cmd, /cmd(\.exe)?$/i, '不能再用 cmd.exe（Node 会把引号转义成 \\" ，cmd 不认）');
  assert.doesNotMatch(line, /\bstart\b/, '不能再借 start 打开文件');
});

test('Windows：命令行里绝不含百分号编码的 URI，也不含转义引号', () => {
  const cmd = osOpenCommand(WIN, 'win32');
  const line = [cmd.cmd, ...cmd.args].join(' ');
  assert.doesNotMatch(line, /file:\/\//, '本地文件不能走 file:// URI');
  assert.doesNotMatch(line, /%E4%BB%93/, '不能把百分号编码路径交给系统');
  assert.doesNotMatch(line, /\\"/, '不能出现 \\" —— cmd 不认它，正是静默失败的原因');
  assert.doesNotMatch(line, /"/, '路径不加引号，交给 Node 处理');
  // 中文路径必须原样传递，不做任何编码。
  assert.ok(line.includes('示例'), '中文路径必须原样传给系统');
});

test('Windows：逗号路径同样走同一条形状（explorer 会在 a,b 上失败）', () => {
  // explorer.exe 把逗号当参数分隔符，`a,b.txt` 会被拆成两项、什么都不打开
  // （实测 3/3 失败）。导出文件名里逗号很常见，所以这里显式守住。
  const comma = 'C:\\example\\result,final.docx';
  const cmd = osOpenCommand(comma, 'win32');
  assert.equal(cmd.cmd, 'rundll32.exe');
  assert.equal(cmd.args[1], comma, '逗号必须整体作为一个参数');
  assert.doesNotMatch(cmd.cmd, /explorer/i, 'explorer.exe 在「逗号后无空格」的路径上会静默失败');
});

test('macOS / Linux：open / xdg-open，同样是纯路径', () => {
  assert.deepEqual(osOpenCommand('/tmp/a b.docx', 'darwin'), { cmd: 'open', args: ['/tmp/a b.docx'] });
  assert.deepEqual(osOpenCommand('/tmp/a b.docx', 'linux'), { cmd: 'xdg-open', args: ['/tmp/a b.docx'] });
});

test('带空格与特殊字符的路径不被拆碎', () => {
  const p = 'C:\\example\\a b\\c&d\\e (1).docx';
  const cmd = osOpenCommand(p, 'win32');
  // 引号由 Node 加；我们传的必须是**未经加工的原字符串**，否则 Node 会二次转义。
  assert.equal(cmd.args[1], p, '带空格/&/括号的路径必须整体作为单个 argv 传递');
});


test('Linux：优先 xdg-open，失败再试 gio open；路径原样传入', () => {
  const p = '/tmp/example/2026-12-28 10:30/export result.html';
  const commands = osOpenCommands(p, 'linux');
  assert.deepEqual(commands.slice(0, 2), [
    { cmd: 'xdg-open', args: [p] },
    { cmd: 'gio', args: ['open', p] },
  ]);
  for (const cmd of commands) {
    assert.equal(cmd.args[cmd.args.length - 1], p, '路径必须整体作为一个 argv，不能被拆碎或改写');
  }
});

test('Windows：候选命令只走 rundll32，路径里的盘符冒号原样保留', () => {
  const p = 'C:\\example\\export result.html';
  const commands = osOpenCommands(p, 'win32');
  assert.deepEqual(commands, [{ cmd: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', p] }]);
  assert.equal(commands[0].args[1], p);
  assert.ok(commands[0].args[1].includes(':'), '盘符后的冒号不能被丢掉');
});
