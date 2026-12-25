/**
 * End-to-end verification of the save-prompt contract the user asked for.
 *
 *   1. rich + raw pane open, close ONE -> content is NOT lost, the file is NOT
 *      saved behind the user's back, and the buffer stays UNSAVED so closing
 *      the last pane still asks;
 *   2. close the LAST pane -> the native prompt stands and its "Don't Save"
 *      answer is respected (buffer and disk keep the saved bytes);
 *   3. a single rich pane, closed -> prompt again, same as (2).
 *
 * The harness auto-answers prompts with "Don't Save", which is observed as
 * "the buffer reverted to disk"; only (1) must put the content back.
 */
import * as vscode from 'vscode';

const EXTENSION_ID = 'CharXu.mdman';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await delay(50);
  }
  throw new Error(`timeout waiting for ${label}`);
}

const panesOf = uri =>
  vscode.window.tabGroups.all.flatMap(group =>
    group.tabs
      .filter(tab => tab.input?.uri?.toString() === uri.toString())
      .map(tab => ({ tab, group: group.viewColumn, viewType: tab.input?.viewType }))
  );

const readDisk = async uri => new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
const has = (text, needle) => text.includes(needle);

async function setup(api, name, { withRawPane }) {
  const uri = vscode.Uri.joinPath(vscode.Uri.file(process.env.MDMAN_TMP), `${name}.md`);
  await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode('# 标题\n\n原文\n'));
  await vscode.commands.executeCommand('vscode.openWith', uri, 'mdman.editor');
  await waitFor(() => api.diagnosticsFor(uri)?.ready, 20000, `${name} rich ready`);
  if (withRawPane) {
    await vscode.commands.executeCommand('mdman.openSource');
    await delay(800);
  }
  const document = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
  const edit = new vscode.WorkspaceEdit();
  edit.replace(
    uri,
    new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)),
    '# 标题\n\n原文 + 新内容\n'
  );
  await vscode.workspace.applyEdit(edit);
  await delay(800);
  return { uri, document };
}

const check = (label, ok, detail = '') => console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${detail ? ' :: ' + detail : ''}`);

export async function run() {
  const extension = vscode.extensions.getExtension(EXTENSION_ID);
  const api = await extension.activate();

  // ---- 1. two panes, close one ----------------------------------------
  {
    const { uri, document } = await setup(api, 'two-panes', { withRawPane: true });
    const before = panesOf(uri).length;
    const rich = panesOf(uri).find(p => p.viewType === 'mdman.editor');
    await vscode.window.tabGroups.close(rich.tab, true);
    await delay(2000);
    const disk = await readDisk(uri);
    check('1 关闭一个窗格后另一个窗格的内容还在', has(document.getText(), '新内容'), document.getText().replace(/\n/g, '\\n'));
    check('1 没有背着用户存盘', !has(disk, '新内容'), disk.replace(/\n/g, '\\n'));
    check('1 缓冲区仍是未保存（最后一个窗格关闭时还会问）', document.isDirty);
    check('1 窗格数 2 -> 1', panesOf(uri).length === 1 && before === 2);
    for (const pane of panesOf(uri)) await vscode.window.tabGroups.close(pane.tab, true);
    await delay(800);
  }

  // ---- 1b. two panes, close the RAW source pane -----------------------
  {
    const { uri, document } = await setup(api, 'close-source-pane', { withRawPane: true });
    const before = panesOf(uri).length;
    const raw = panesOf(uri).find(p => p.viewType !== 'mdman.editor');
    check('1b 找到源码窗格', !!raw, panesOf(uri).map(p => p.viewType).join(','));
    if (raw) {
      await vscode.window.tabGroups.close(raw.tab, true);
      await delay(2000);
      const disk = await readDisk(uri);
      check('1b 关闭源码窗格后编辑区内容还在', has(document.getText(), '新内容'), document.getText().replace(/\n/g, '\\n'));
      check('1b 没有背着用户存盘', !has(disk, '新内容'), disk.replace(/\n/g, '\\n'));
      check('1b 缓冲区仍是未保存', document.isDirty);
      check('1b 窗格数 2 -> 1', panesOf(uri).length === 1 && before === 2);
      for (const pane of panesOf(uri)) await vscode.window.tabGroups.close(pane.tab, true);
      await delay(1500);
      check('1b 关闭最后一个窗格时提示生效（缓冲区回到已保存内容）', !has(document.getText(), '新内容'));
    }
  }

  // ---- 2. two panes, close one, then the last --------------------------
  {
    const { uri, document } = await setup(api, 'close-both', { withRawPane: true });
    const rich = panesOf(uri).find(p => p.viewType === 'mdman.editor');
    await vscode.window.tabGroups.close(rich.tab, true);
    await delay(2000);
    const remaining = panesOf(uri);
    check('2 关第一个后仍是未保存', document.isDirty, `panes=${remaining.length}`);
    if (remaining.length === 1) {
      await vscode.window.tabGroups.close(remaining[0].tab, true);
      await delay(2000);
      const disk = await readDisk(uri);
      check('2 关闭最后一个窗格时提示生效（缓冲区回到已保存内容）', !has(document.getText(), '新内容'));
      check('2 磁盘未被改写', !has(disk, '新内容'));
    } else {
      check('2 关闭最后一个窗格时提示生效', false, `剩余窗格 ${remaining.length}`);
    }
  }

  // ---- 3. single pane, close it ----------------------------------------
  {
    const { uri, document } = await setup(api, 'single-pane', { withRawPane: false });
    check('3 单窗格时是脏的', document.isDirty);
    const rich = panesOf(uri).find(p => p.viewType === 'mdman.editor');
    await vscode.window.tabGroups.close(rich.tab, true);
    await delay(2000);
    check('3 只有一个窗格时关闭仍会提示（缓冲区回到已保存内容）', !has(document.getText(), '新内容'));
  }
}