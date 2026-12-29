/** Resolve how Windows would open a file, so we can start the program directly. */
import { execFile } from 'node:child_process';

export interface ResolvedOpen {
  exe: string;
  args: string[];
}

/** 一次 `reg query`；读不到返回 null（键不存在、值不存在、非 REG_SZ 都算读不到）。 */
function regQuery(key: string, value: string | null): Promise<string | null> {
  return new Promise(resolve => {
    const args = value ? ['query', key, '/v', value] : ['query', key, '/ve'];
    execFile('reg.exe', args, { windowsHide: true }, (error, stdout) => {
      if (error || !stdout) {
        resolve(null);
        return;
      }
      // 只认值行：键名行里也有文本，按 `REG_SZ` 锚定最稳。
      const match = stdout.match(/^\s+(?:\(默认\)|\S+)\s+REG_SZ\s+(.+)$/m);
      resolve(match ? match[1].trim() : null);
    });
  });
}

/** `%SystemRoot%` 这类环境变量在命令行里很常见，必须展开才能 spawn。 */
function expandEnv(text: string): string {
  return text.replace(/%([^%]+)%/g, (whole, name: string) => process.env[name] ?? whole);
}

/**
 * 把关联命令行拆成 `{ exe, args }`。
 *
 * 命令行形状是 `"C:\…\X.EXE" /n "%1" /o "%u"`：第一段是 exe（可能带引号也可能不带），
 * 后面是按空白切分的参数（引号内的空格不算分隔符）。`%1` 换成文件路径，`%u` 整个丢掉。
 *
 * 导出是为了让 `node --test` 能钉住各种形状——这个仓库在「打开器命令形状」上已经
 * 出过两次 bug（cmd 的 `\"`、explorer 的逗号），形状值得单独测。
 */
export function parseOpenCommand(command: string, target: string): ResolvedOpen | null {
  const expanded = expandEnv(command).trim();
  if (!expanded) return null;

  let exe: string;
  let rest: string;
  if (expanded.startsWith('"')) {
    const end = expanded.indexOf('"', 1);
    if (end < 0) return null;
    exe = expanded.slice(1, end);
    rest = expanded.slice(end + 1);
  } else {
    const space = expanded.indexOf(' ');
    exe = space < 0 ? expanded : expanded.slice(0, space);
    rest = space < 0 ? '' : expanded.slice(space);
  }
  if (!exe) return null;

  const tokens = rest.match(/"[^"]*"|\S+/g) ?? [];
  // 先展开再把 `%u` 连同紧邻的开关一起丢掉。分两遍是因为 `/o` 与 `"%u"` 是两个 token，
  // 但只有它们**相邻**时才是一组（`/o "%u"`）；单独的 `%u` 直接丢。
  const cleaned: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const raw = tokens[i];
    const bare = raw.replace(/^"|"$/g, '');
    if (/%u/i.test(bare)) {
      // `/o` 这种「专门喂给 %u 的开关」也一起丢掉，否则程序会收到一个悬空参数。
      if (cleaned.length > 0 && /^\/[a-z]$/i.test(cleaned[cleaned.length - 1])) {
        cleaned.pop();
      }
      continue;
    }
    // Chromium 的 `--single-argument` 会把后面的剩余命令行**原样**当成一个参数；
    // Node 对含空格的路径会自动加引号，Chrome 于是把引号当成路径的一部分，
    // 把 `"D:\... b.html"` 当 URL 打开成 http://"d/...。去掉该开关，让路径走
    // 普通 argv（由 Node 正确加引号、Chrome 正常解引号）。
    if (bare.toLowerCase() === '--single-argument') continue;
    cleaned.push(raw);
  }

  const args = cleaned.map(token => {
    const bare = token.replace(/^"|"$/g, '');
    return bare === '%1' || bare === '%L' ? target : expandEnv(bare);
  });
  // 命令行没有文件占位符（少数关联把文件写死在参数里）：补上，否则打不开。
  if (!args.includes(target)) args.push(target);

  return { exe, args };
}

/**
 * 解析某个扩展名的打开命令。读不到关联时返回 null，由调用方退回 `rundll32`。
 *
 * 结果由调用方缓存：同一会话里关联不会变，而每次解析要两三次 `reg.exe`（异步约
 * 63ms）。这里不做缓存，是为了让测试能干净地验证每一层回落。
 */
export async function resolveOpenCommand(ext: string, target: string): Promise<ResolvedOpen | null> {
  if (process.platform !== 'win32') return null;
  const key = ext.startsWith('.') ? ext : `.${ext}`;

  let progId: string | null = null;
  try {
    progId = await regQuery(
      `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\${key}\\UserChoice`,
      'ProgId'
    );
  } catch {
    progId = null;
  }
  if (!progId) {
    progId = await regQuery(`HKCR\\${key}`, null);
  }
  if (!progId) return null;

  const command = await regQuery(`HKCR\\${progId}\\shell\\open\\command`, null);
  if (!command) return null;

  return parseOpenCommand(command, target);
}