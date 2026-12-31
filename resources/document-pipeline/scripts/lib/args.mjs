// scripts/lib/args.mjs —— 命令行解析（管线里 6 个脚本共用一份）
//
// 起因：每个脚本各写了一段 argv 循环，口径互不相同 —— md2docx 只认
// `--reference=ref.docx`，而它自己的用法注释写的是 `--reference ref.docx`；
// render-mermaid 又是第三种写法（猜：下一个 token 不像文档路径就当值吃掉）。
// 于是「照文档敲」的命令**不报错、只是静默地按默认值跑**，是这个项目反复踩的
// 那类静默失败。
//
// 这里只做一件事：把「等号形式」与「空格形式」都认下来，且**值的判定不靠猜** ——
// 每个脚本声明哪些选项取值（value）、哪些是开关（flag）。写进注册表而不是让解析器
// 去猜的原因是：`--toc doc.mdtxt` 里 `doc.mdtxt` 是位置参数而不是 `--toc` 的值，
// 猜错就会把源文件吃掉、然后报「文件不存在」，比不支持空格形式更难查。
//
// 未知选项一律当开关（true），不吃下一个 token —— 这样打错字（`--refrence x`）
// 时那个值会落成位置参数，脚本自己会因为「源文件找不到」而报错，不会静默。
//
// 登记表同时也是文档一致性的锚点：test/cliArgs.test.mjs 会检查每个脚本
// 「注释里提到的选项」与「源码里读的 opt 键」都在这张表里，防止注释与实现再次漂移。

/** 短选项 → 长选项名：`-o x` 落成 `opt.out`（各脚本一直读的是 opt.out）。 */
const SHORT = { o: 'out' };

/**
 * 每个脚本的参数登记表。
 *  - `value`：取值的选项（支持 `--k=v` 与 `--k v`）
 *  - `flag`：开关（只出现 `--k`，或 `--k=0` / `--k=false` 这种显式关闭）
 */
export const CLI = {
  'md2docx.mjs': {
    value: [
      'out', 'reference', 'reference-out', 'style', 'assets',
      'title', 'author', 'page', 'margins',
      'toc-depth', 'toc-title', 'mermaid-scale', 'body-font', 'latin-font', 'body-size', 'heading-font', 'heading-size', 'reviews',
    ],
    flag: [
      'toc', 'json', 'no-style', 'no-mermaid', 'no-plantuml', 'no-furniture', 'no-update-fields',
      'keep-tmp', 'keep-md-toc', 'keep-mermaid-code', 'keep-meta-title',
      'no-center-cover-tables', 'no-first-h1-as-title',
    ],
  },
  'md2html.mjs': {
    value: ['out', 'css', 'title', 'author', 'lang', 'toc-depth', 'mermaid-scale'],
    flag: ['no-mermaid', 'keep-mermaid-code', 'json'],
  },
  'md2epub.mjs': {
    value: ['out', 'css', 'title', 'author', 'lang', 'toc-depth', 'mermaid-scale'],
    flag: ['no-mermaid', 'keep-mermaid-code', 'json'],
  },
  'md2pdf.mjs': {
    value: ['out', 'css', 'title', 'author', 'lang', 'toc-depth', 'mermaid-scale', 'page-size', 'margins'],
    flag: ['no-mermaid', 'keep-mermaid-code', 'no-page-numbers', 'json'],
  },
  'make-reference.mjs': {
    value: ['out', 'body-font', 'head-font', 'latin-font', 'size', 'margins'],
    flag: [],
  },
  'build-reference.mjs': {
    value: ['out', 'base'],
    flag: [],
  },
  'extract-style.mjs': {
    value: ['out', 'name', 'furniture-dir'],
    flag: ['no-furniture'],
  },
  'render-mermaid.mjs': {
    value: ['out-dir', 'prefix', 'scale', 'theme', 'concurrency', 'measure-viewport'],
    flag: ['no-baseline', 'dry-run'],
  },
  'render-plantuml.mjs': {
    value: ['out-dir', 'prefix', 'scale'],
    flag: ['dry-run'],
  },
  'validate-docx.mjs': {
    value: [],
    flag: ['json'],
  },
  'docx2md.mjs': {
    value: ['assets', 'build', 'title', 'version', 'style-out', 'reviews'],
    flag: ['no-numbering', 'no-todo', 'no-style', 'no-verify', 'toc'],
  },
  'pdf2md.mjs': {
    value: ['title', 'assets'],
    flag: [],
  },
  'patch-document-xml.mjs': {
    value: [],
    flag: [],
  },
  'postprocess.mjs': {
    value: ['in', 'out', 'assets', 'media', 'docx', 'title', 'version'],
    flag: ['toc', 'no-todo'],
  },
  'lint.mjs': {
    value: [],
    flag: [],
  },
  'fix-numbering.mjs': {
    value: [],
    flag: ['fix', 'no-backup', 'json'],
  },
  'verify.mjs': {
    value: ['show'],
    flag: [],
  },
};

/** 取值选项 → 值看起来像「关」时怎么办：显式关闭的写法。 */
const OFF = new Set(['0', 'false', 'no', 'off', 'none']);

/**
 * @param {string[]} argv  `process.argv.slice(2)`
 * @param {string} script  `CLI` 里的键（脚本文件名）
 * @returns {{ pos: string[], opt: Record<string, string|boolean>, bare: string[] }}
 *   `bare` = 登记为「取值」却只给了选项名（裸 `--out` / `--reference`）。调用方
 *   应当用 assertNoBare 报错，不要让它继续走 —— 裸 `--page` 会**静默**按默认值跑，
 *   而裸 `--reference` 会一路走到 `path.resolve(true)` 抛出看不懂的 Node 栈。
 */
export function parseArgs(argv, script) {
  const spec = CLI[script];
  // 没登记就抛：静默地当「没有任何选项取值」会让空格形式又变成不支持，
  // 而且是安静地变回去 —— 正是要根除的那种失败。
  if (!spec) throw new Error(`lib/args.mjs 没有登记 ${script} 的参数（请在 CLI 表里补上）`);
  const takesValue = new Set(spec.value);
  // 短选项也按取值处理：`-o x` 与 `--out x` 应当等价，否则两种写法又会分叉。
  for (const long of Object.values(SHORT)) takesValue.add(long);

  const pos = [];
  const opt = {};
  const bare = [];
  const put = (name, value) => {
    if (value === true && takesValue.has(name)) bare.push(name);
    opt[name] = value;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];

    // 短选项 `-o x`（映射成长选项名，与老实现写出的 opt.out 一致）
    if (/^-[^-]/.test(a)) {
      const name = SHORT[a.slice(1)] || a.slice(1);
      const next = argv[i + 1];
      if (takesValue.has(name) && next !== undefined && !next.startsWith('-')) { put(name, next); i += 1; continue; }
      put(name, true);
      continue;
    }

    // 位置参数
    if (!a.startsWith('--')) { pos.push(a); continue; }

    // 等号形式：`--k=v`（v 里可以再有 `=`，只切第一个）
    const eq = a.indexOf('=');
    if (eq >= 0) { opt[a.slice(2, eq)] = a.slice(eq + 1); continue; }

    // 空格形式：只有「登记为取值」的选项才吃下一个 token，且下一个不能是另一个选项
    const name = a.slice(2);
    const next = argv[i + 1];
    if (takesValue.has(name) && next !== undefined && !next.startsWith('-')) { put(name, next); i += 1; continue; }
    put(name, true);
  }
  return { pos, opt, bare };
}

/**
 * 取值选项没给值就报错退出（`--out` 后面忘了写路径）。
 *
 * 为什么当成错误而不是「回退默认值」：这个项目反复栽在**静默**上。`--page` 裸写时
 * 老实现安静地用 A4（恰好是默认值），用户以为指定了页面；`--reference` 裸写则抛
 * `ERR_INVALID_ARG_TYPE`，栈里看不出是哪个参数写错。两种都不如直接说人话。
 */
export function assertNoBare(bare, script) {
  if (!bare.length) return;
  console.error(`❌ ${script}：这些选项需要给值，但只写了选项名：${bare.map((k) => '--' + k).join('、')}`);
  console.error('   写法：`--选项=值` 或 `--选项 值`；只要开关不要值的选项见脚本用法注释。');
  process.exit(2);
}

/** 开关是否打开：`--no-mermaid` / `--no-mermaid=0` / `--no-mermaid=false` 都算关。 */
export const flagOn = (opt, name) => {
  const v = opt[name];
  if (v === undefined) return false;
  if (v === true) return true;
  return !OFF.has(String(v).toLowerCase());
};

/** 取字符串值；裸 `--k`（没给值）或没给都落回默认值。 */
export const strOpt = (opt, name, fallback) => (typeof opt[name] === 'string' ? opt[name] : fallback);
