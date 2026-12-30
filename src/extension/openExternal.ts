/** 用系统默认程序打开本地文件。 */
import { spawn } from 'node:child_process';
import * as path from 'node:path';
import { resolveOpenCommand } from './fileAssociation';

export interface OsOpener {
  cmd: string;
  args: string[];
}

/**
 * 按平台给出「用默认程序打开本地文件」的候选命令。
 *
 * 每个候选都只接收**原始路径**作为独立 argv：不拼 shell 字符串、不做 URL
 * 编码、不假设盘符或分隔符，路径在 Windows / Linux / macOS 上原样传递。
 */
export function osOpenCommands(filePath: string, platform: string = process.platform): OsOpener[] {
  if (platform === 'win32') {
    // 真 exe + 纯路径 + 路径作为独立 argv：全程没有 cmd 解析，也没有百分号编码。
    return [{ cmd: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', filePath] }];
  }
  if (platform === 'darwin') return [{ cmd: 'open', args: [filePath] }];
  // Linux 桌面没有统一的 opener：xdg-open 是标准入口，gio 是 GNOME/GLib 的回退。
  // WSL 里优先 wslview（直接交给 Windows 默认程序），没有它再试 Linux 侧入口。
  const commands: OsOpener[] = [];
  if (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) {
    commands.push({ cmd: 'wslview', args: [filePath] });
  }
  commands.push(
    { cmd: 'xdg-open', args: [filePath] },
    { cmd: 'gio', args: ['open', filePath] },
  );
  return commands;
}

/** 兼容调用方：取该平台的首选命令。 */
export function osOpenCommand(filePath: string, platform: string = process.platform): OsOpener {
  return osOpenCommands(filePath, platform)[0];
}

/** 交给系统打开，返回是否成功发出请求。 */
const resolvedCache = new Map<string, OsOpener>();

async function launchDetached(
  cmd: string,
  args: string[],
  verifyExit = false
): Promise<boolean> {
  return new Promise<boolean>(resolve => {
    try {
      const child = spawn(cmd, args, {
        // detached + unref：打开的应用要活过扩展宿主的子进程表，
        // 也不能因为我们握着手柄而拖慢 VS Code 退出。
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      const finish = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (ok) child.unref();
        resolve(ok);
      };
      child.on('error', () => finish(false));
      child.on('spawn', () => {
        if (!verifyExit) {
          child.unref();
          finish(true);
          return;
        }
        // Linux 的 xdg-open 可能启动后很快以非 0 退出（没有可用浏览器）。
        // 等一小会儿看它是否失败；仍在运行则视为已交接。
        timer = setTimeout(() => finish(true), 1200);
        child.on('exit', code => finish(code === 0));
      });
    } catch {
      resolve(false);
    }
  });
}

/** 按扩展名解析一次关联，结果缓存。非 Windows 或解析失败返回 null。 */
async function nativeOpenerFor(filePath: string): Promise<OsOpener | null> {
  if (process.platform !== 'win32') return null;
  // `extname` 而不是手切 `lastIndexOf('.')`：后者在 `<盘符>:\dir.v2\README` 这种
  // 「目录名里带点、文件名没有扩展名」的路径上会切出 `.v2\README`。
  const ext = path.extname(filePath).toLowerCase();
  if (!ext) return null;

  const cached = resolvedCache.get(ext);
  if (cached) {
    // 缓存的是「程序 + 参数模板」，文件路径每次不同，必须换进去。
    return { cmd: cached.cmd, args: cached.args.map(a => (a === CACHED_TARGET ? filePath : a)) };
  }

  const resolved = await resolveOpenCommand(ext, CACHED_TARGET);
  if (!resolved) return null;
  resolvedCache.set(ext, { cmd: resolved.exe, args: resolved.args });
  return { cmd: resolved.exe, args: resolved.args.map(a => (a === CACHED_TARGET ? filePath : a)) };
}

/** 占位符：解析与缓存都以它代替真实路径，取用时再换回来。 */
const CACHED_TARGET = '\u0000__TARGET__';

export async function openWithOs(filePath: string): Promise<boolean> {
  // Windows 先试关联里的程序；其余平台没有注册表关联可查。
  let native: OsOpener | null = null;
  try {
    native = await nativeOpenerFor(filePath);
  } catch {
    native = null;
  }
  if (native && (await launchDetached(native.cmd, native.args))) return true;

  const verifyExit = process.platform !== 'win32';
  for (const opener of osOpenCommands(filePath)) {
    if (await launchDetached(opener.cmd, opener.args, verifyExit)) return true;
  }
  return false;
}
