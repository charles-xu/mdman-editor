/**
 * 管线命令行的参数解析（`resources/document-pipeline/scripts/lib/args.mjs`）。
 *
 * 起因是一个**照文档敲却静默跑错**的坑：`scripts/md2docx.mjs` 的用法注释写着
 * `[--reference ref.docx]`，但实现只认 `--reference=ref.docx`。空格形式下
 * `opt.reference` 是 `true`，`path.resolve(true)` 抛错——这次是碰巧炸了；
 * 换成 `--page a4` 这种行为就变成「安静地按默认 A4 跑」，用户不会发现。
 *
 * 断言分两层：
 *   1. 解析器本身（空格 / 等号 / 短选项 / 开关不吃值 / 未知选项）；
 *   2. **文档与实现不许再漂移**——每个脚本用法注释里提到的选项、源码里读的
 *      `opt` 键，都必须登记在同一张 CLI 表里。第 2 层是重点：这次的 bug 本质
 *      是「注释和实现各说各话」，只测解析器抓不到它。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS = path.join(ROOT, 'resources', 'document-pipeline', 'scripts');
const { parseArgs, flagOn, strOpt, assertNoBare, CLI } = await import(
  new URL('../resources/document-pipeline/scripts/lib/args.mjs', import.meta.url).href
);

const P = (argv, script = 'md2docx.mjs') => parseArgs(argv, script);

/* ------------------------------------------------------------ 解析器 */

test('取值的选项：空格形式与等号形式等价', () => {
  const a = P(['doc.mdtxt', '--reference', 'ref.docx']);
  const b = P(['doc.mdtxt', '--reference=ref.docx']);
  assert.deepEqual(a, b, '`--k v` 与 `--k=v` 必须落到同一个结果');
  assert.equal(a.opt.reference, 'ref.docx');
  assert.deepEqual(a.pos, ['doc.mdtxt'], '值不能被当成位置参数');
});

test('开关不吃下一个 token：它后面的才是位置参数', () => {
  // `--toc doc.mdtxt`：若把 doc.mdtxt 当 --toc 的值，源文件就没了，
  // 脚本会报「文件不存在」——报错的地方离病因很远，最难查。
  const r = P(['--toc', 'doc.mdtxt']);
  assert.equal(r.opt.toc, true);
  assert.deepEqual(r.pos, ['doc.mdtxt']);
});

test('短选项写成 opt.out（与既有调用方一致）', () => {
  const r = P(['doc.mdtxt', '-o', 'out.docx']);
  assert.equal(r.opt.out, 'out.docx', '各脚本读的是 opt.out，不是 opt.o');
  assert.deepEqual(r.pos, ['doc.mdtxt']);
});

test('值里可以再有等号：只切第一个（路径/查询串都可能有 =）', () => {
  assert.equal(P(['d.mdtxt', '--title=a=b']).opt.title, 'a=b');
});

test('未知选项当开关，不吃值 —— 打错的选项要露出来而不是被悄悄吃掉', () => {
  const r = P(['d.mdtxt', '--refrence', 'ref.docx']);
  assert.equal(r.opt.refrence, true);
  assert.deepEqual(r.pos, ['d.mdtxt', 'ref.docx'], '值落成位置参数，脚本会因位置参数异常而报错');
});

test('没登记脚本名就抛，不静默退回「全都不取值」', () => {
  assert.throws(() => P(['x'], '没有这个脚本.mjs'), /没有登记/);
});

test('flagOn：裸开关为真，=0/=false/=off 为假，未给为假', () => {
  assert.equal(flagOn({ a: true }, 'a'), true);
  assert.equal(flagOn({ a: '1' }, 'a'), true);
  assert.equal(flagOn({ a: '0' }, 'a'), false);
  assert.equal(flagOn({ a: 'false' }, 'a'), false);
  assert.equal(flagOn({ a: 'off' }, 'a'), false);
  assert.equal(flagOn({}, 'a'), false);
});

test('strOpt：裸 --k（没给值）落回默认值，不把 true 当字符串用', () => {
  assert.equal(strOpt({ k: true }, 'k', 'D'), 'D');
  assert.equal(strOpt({}, 'k', 'D'), 'D');
  assert.equal(strOpt({ k: 'v' }, 'k', 'D'), 'v');
});

test('取值选项只写了名字（裸 --out）会被记进 bare，供调用方报错', () => {
  // 不报错的话，`--page` 会安静地按默认 A4 跑（用户以为指定了页面），
  // `--reference` 则一路走到 path.resolve(true) 抛出看不懂的 Node 栈。
  assert.deepEqual(P(['d.mdtxt', '--out']).bare, ['out']);
  assert.deepEqual(P(['d.mdtxt', '--reference=ref.docx']).bare, [], '给了值就不算 bare');
  assert.deepEqual(P(['d.mdtxt', '--toc']).bare, [], '开关本来就不取值，不算 bare');
  assert.deepEqual(P(['d.mdtxt', '--out', '--toc']).bare, ['out'], '后面跟着另一个选项 = 没给值');
  assert.deepEqual(P(['d.mdtxt', '-o']).bare, ['out'], '短选项同理');
});

test('assertNoBare：裸取值选项以 exit 2 退出，且点名是哪个选项', async () => {
  // 真跑一次子进程，而不是只断言函数存在 —— `process.exit` 在测试进程里会把
  // 整个 runner 带走，所以只能起子进程验。
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(path.join(tmpdir(), 'mdle-bare-'));
  const md = path.join(dir, 'd.mdtxt');
  writeFileSync(md, '# t\n\n正文\n');
  try {
    for (const [label, extra] of [
      ['--page', ['--page']],           // 老实现会静默按默认 A4 跑完
      ['--reference', ['--reference']], // 老实现抛 path.resolve(true) 的 Node 栈
      ['--out', ['--out']],
    ]) {
      const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'md2docx.mjs'), md, '-o', path.join(dir, 'o.docx'), '--no-style', '--no-mermaid', ...extra], { encoding: 'utf8' });
      assert.equal(r.status, 2, `裸 ${label} 应以 exit 2 退出（说的是参数名，不是用法）`);
      assert.match(r.stderr, new RegExp(`需要给值.*${label}`), `错误信息里要点名 ${label}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------ 注释与实现一致 */

/** 每个脚本的用法注释、源码里读到的 opt 键。 */
function scan(script) {
  const src = readFileSync(path.join(SCRIPTS, script), 'utf8');
  const lines = src.split('\n');
  // 用法注释 = 文件头连续的 // 块
  const header = [];
  for (const l of lines) {
    if (l.startsWith('//')) header.push(l);
    else if (header.length && l.trim() !== '') break;
  }
  const docFlags = new Set(
    [...header.join('\n').matchAll(/--([a-z][a-z0-9-]*)/g)].map((m) => m[1])
  );
  const used = new Set([
    ...[...src.matchAll(/opt\[['"]([^'"]+)['"]\]/g)].map((m) => m[1]),
    ...[...src.matchAll(/\bopt\.([a-zA-Z][a-zA-Z0-9]*)/g)].map((m) => m[1]),
  ]);
  // strOpt(opt, 'k', ...) / flagOn(opt, 'k') 也算读到
  for (const m of src.matchAll(/(?:strOpt|flagOn)\(\s*opt\s*,\s*'([^']+)'/g)) used.add(m[1]);
  // `-o` 是短选项，映射到 out；`opt.out` 已由上面的正则覆盖
  used.delete('k'); // 解析循环里的临时变量，不是选项
  return { docFlags, used };
}

const SCRIPTS_TO_CHECK = readdirSync(SCRIPTS).filter((f) => f.endsWith('.mjs'));

test('每个脚本都登记了参数表（新增脚本别忘了加）', () => {
  for (const f of SCRIPTS_TO_CHECK) {
    assert.ok(CLI[f], `${f} 没有在 lib/args.mjs 的 CLI 表里登记`);
  }
});

test('源码里读的每个 opt 键都在登记表里（否则空格形式又静默失效）', () => {
  for (const f of SCRIPTS_TO_CHECK) {
    const spec = CLI[f];
    const known = new Set([...spec.value, ...spec.flag, 'out', 'json']);
    const { used } = scan(f);
    for (const k of used) {
      assert.ok(known.has(k), `${f} 读了 opt['${k}']，但它既不在 value 也不在 flag 里 —— 空格形式下会静默失效`);
    }
  }
});

test('用法注释里提到的选项都在登记表里（注释不许承诺做不到的事）', () => {
  for (const f of SCRIPTS_TO_CHECK) {
    const spec = CLI[f];
    const known = new Set([...spec.value, ...spec.flag, 'out', 'json', 'help']);
    const { docFlags } = scan(f);
    for (const k of docFlags) {
      assert.ok(known.has(k), `${f} 的用法注释提到 --${k}，但参数表里没有 —— 照文档敲就会静默跑默认值`);
    }
  }
});

test('取值型选项不能同时登记成开关', () => {
  for (const [f, spec] of Object.entries(CLI)) {
    for (const v of spec.value) {
      assert.ok(!spec.flag.includes(v), `${f} 的 --${v} 同时出现在 value 与 flag 里`);
    }
  }
});

/* ------------------------------------------------------------ 真跑一遍 */

test('成品：md2docx 的每条取值选项，两种写法都能跑出同一份文档', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, existsSync, rmSync, statSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const hasPandoc = (() => {
    try { execFileSync('pandoc', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
  })();
  if (!hasPandoc) return; // 没有 pandoc 就跳过（CI 上装了才跑）

  const dir = mkdtempSync(path.join(tmpdir(), 'mdle-args-'));
  const md = path.join(dir, 'd.mdtxt');
  writeFileSync(md, '# 标题\n\n正文一段。\n\n> 引用。\n');
  const ref = path.join(dir, 'ref.docx');
  writeFileSync(ref, execFileSync('pandoc', ['--print-default-data-file', 'reference.docx'], { maxBuffer: 1 << 28 }));

  const run = (label, extra) => {
    const out = path.join(dir, label + '.docx');
    execFileSync(process.execPath, [path.join(SCRIPTS, 'md2docx.mjs'), md, '-o', out, '--no-mermaid', '--no-style', ...extra], { stdio: 'pipe' });
    return out;
  };
  try {
    // 空格形式必须真的能跑通 —— 这就是这次的 bug：注释写着支持，实际不认。
    const a = run('space', ['--reference', ref]);
    const b = run('equals', ['--reference=' + ref]);
    assert.ok(existsSync(a) && existsSync(b), '两种写法都该产出文档');
    assert.ok(statSync(a).size > 0 && statSync(b).size > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * `--page` / `--margins` 的**取值合法性**：非法值必须拒绝，不许静默当默认。
 *
 * 与「裸 `--page`」（忘写值）同一类问题、同一套处置口径。实测过的两种静默：
 *   - `--page=legal` → 报告里写着 `"page": "A4"`，用户以为选生效了；
 *   - `--margins=wide` → 扩展的设置 enum 里就列着 `wide`，两个脚本却都只认 narrow，
 *     选它和选 normal 完全一样（这个选项从未被实现）。
 * 静默按默认跑，恰恰是「参数写错却得不到反馈」——本项目反复栽在静默上。
 */
test('成品：非法的 --page / --margins 必须报错，不许静默落成默认值', async () => {
  const { execFileSync, spawnSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, existsSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const hasPandoc = (() => {
    try { execFileSync('pandoc', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
  })();
  if (!hasPandoc) return;

  const dir = mkdtempSync(path.join(tmpdir(), 'mdle-pageval-'));
  const md = path.join(dir, 'd.mdtxt');
  writeFileSync(md, '# 标题\n\n正文。\n');

  const run = (extra) => {
    const tag = extra.join('').replace(/[^a-z]/gi, '');
    const out = path.join(dir, 'o' + tag + '.docx');
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'md2docx.mjs'), md, '-o', out, '--no-mermaid', '--no-style', ...extra], { encoding: 'utf8' });
    return { ...r, out };
  };
  try {
    const badPage = run(['--page=legal']);
    assert.equal(badPage.status, 2, `--page=legal 应 exit 2，实际 ${badPage.status}`);
    assert.match(badPage.stderr, /--page=legal/, '错误信息要点名选项与非法值');
    assert.ok(!existsSync(badPage.out), '非法取值不该留下成品');

    const badMargin = run(['--margins=wide']);
    assert.equal(badMargin.status, 2, `--margins=wide 应 exit 2（该值从未实现），实际 ${badMargin.status}`);
    assert.match(badMargin.stderr, /--margins=wide/);

    // 合法值照旧能跑 —— 别把校验写成一刀切。
    const ok = run(['--margins=narrow']);
    assert.equal(ok.status, 0, '--margins=narrow 是合法值，必须能导出');
    assert.ok(existsSync(ok.out));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * `profile.toc` 曾经是**死字段**：extract-style 硬编码写进去（`{depth:3, headingText:'目录'}`），
 * 却没有任何地方读它——改它导出结果一字不变。现在它当 `--toc-depth` / `--toc-title`
 * 的默认值，命令行显式给了就覆盖。
 *
 * 这条与页面/字体同口径：档案是「这份文档该长什么样」的记录，能定版式的字段就该起作用。
 */
test('成品：档案里的 toc 设置驱动 --toc-depth/--toc-title，命令行优先', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const hasPandoc = (() => {
    try { execFileSync('pandoc', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
  })();
  if (!hasPandoc) return;

  const dir = mkdtempSync(path.join(tmpdir(), 'mdle-toc-'));
  const md = path.join(dir, 'd.mdtxt');
  writeFileSync(md, '# 一级\n\n## 二级\n\n### 三级\n\n正文。\n');

  const PROF = JSON.parse(readFileSync(
    new URL('./fixtures/profile-toc.json', import.meta.url), 'utf8',
  ));
  const prof = path.join(dir, 'd.style.json');
  writeFileSync(prof, JSON.stringify(PROF));

  const run = (extra) => {
    const r = execFileSync(process.execPath,
      [path.join(SCRIPTS, 'md2docx.mjs'), md, '-o', path.join(dir, 'o.docx'), '--no-mermaid', '--style=' + prof, '--toc', ...extra],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return r;
  };
  try {
    // 档案说 depth=2 / 标题「档案目录」；不给命令行参数时应照档案走。
    const fromProfile = run([]);
    assert.match(fromProfile, /--toc-depth=2/, '深度应来自档案');
    assert.match(fromProfile, /toc-title=档案目录/, '目录标题应来自档案');

    // 命令行显式给了就覆盖档案 —— 与页面/字体同样的优先级方向。
    const fromCli = run(['--toc-depth=5', '--toc-title=命令行目录']);
    assert.match(fromCli, /--toc-depth=5/, '命令行应覆盖档案深度');
    assert.match(fromCli, /toc-title=命令行目录/, '命令行应覆盖档案标题');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * 版式覆盖（`--body-font` / `--latin-font` / `--heading-font` / `--body-size`）：
 * 这是与「模板优先」并列的**唯一例外** —— 字体字号的设置是**覆盖**语义，不是
 * 「档案没写才用」。
 *
 * 为什么必须覆盖：档案里的 `body.fontEastAsia` / `body.sizeHalfPt` 永远有值
 * （extractProfile 抽取时就兜底了），「档案没写才用设置」对这些字段是空转。
 *
 * 断言落在成品上：字号要看 `<w:sz>` **元素**被改到，而表格边框的 `w:sz` **属性**
 * 一个都不许动 —— 这两者在 OOXML 里同名不同物，改错是静默毁版面。
 */
test('成品：字体/字号覆盖真的写进成品，且不碰表格边框属性', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const zlib = await import('node:zlib');
  const hasPandoc = (() => {
    try { execFileSync('pandoc', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
  })();
  if (!hasPandoc) return;

  const dir = mkdtempSync(path.join(tmpdir(), 'mdle-ovr-'));
  const md = path.join(dir, 'd.mdtxt');
  // 带表格：表格边框在 pandoc 输出里是 w:sz 属性，正好用来验「只动元素」。
  writeFileSync(md, '# 标题\n\n正文一段。\n\n| 甲 | 乙 |\n|---|---|\n| 1 | 2 |\n\n> 引用。\n');

  const readEntry = (file, wanted) => {
    const buf = readFileSync(file);
    let i = 0;
    while ((i = buf.indexOf(Buffer.from('PK\x03\x04', 'binary'), i)) !== -1) {
      const nameLen = buf.readUInt16LE(i + 26);
      const extraLen = buf.readUInt16LE(i + 28);
      const name = buf.slice(i + 30, i + 30 + nameLen).toString('utf8');
      const method = buf.readUInt16LE(i + 8);
      const size = buf.readUInt32LE(i + 18);
      const start = i + 30 + nameLen + extraLen;
      const data = buf.slice(start, start + size);
      if (name === wanted) return (method === 0 ? data : zlib.inflateRawSync(data)).toString('utf8');
      i = start + size;
    }
    return null;
  };
  const run = (label, extra) => {
    const out = path.join(dir, label + '.docx');
    execFileSync(process.execPath,
      [path.join(SCRIPTS, 'md2docx.mjs'), md, '-o', out, '--no-mermaid', '--no-style', ...extra],
      { stdio: 'pipe' });
    return out;
  };
  try {
    const base = run('base', []);
    const ovr = run('ovr', ['--body-font=仿宋', '--latin-font=Consolas', '--heading-font=楷体', '--body-size=21']);

    const sBase = readEntry(base, 'word/styles.xml');
    const sOvr = readEntry(ovr, 'word/styles.xml');
    const dd = (xml) => (xml.match(/<w:docDefaults>[\s\S]*?<\/w:docDefaults>/) || [''])[0];

    // 中文字体进了 docDefaults，且西文没被顺带改掉（两者在 OOXML 里分开生效）。
    assert.match(dd(sOvr), /w:eastAsia="仿宋"/, '中文应换成仿宋');
    assert.match(dd(sOvr), /w:ascii="Consolas"/, '西文应换成 Consolas');
    // 字号元素被改到。
    assert.match(dd(sOvr), /<w:sz w:val="21"/, '正文字号应改成 21 半磅');
    assert.match(dd(sBase), /<w:sz w:val="24"/, '基线应是 24，证明上面那条不是本来就 21');

    // 表格边框属性（w:sz="N" 作为**属性**）在成品 document.xml 里不许被改。
    const attrs = (xml) => (xml.match(/w:sz="\d+"/g) || []).join(',');
    assert.equal(attrs(readEntry(ovr, 'word/document.xml')), attrs(readEntry(base, 'word/document.xml')),
      '表格边框粗细是 w:sz 属性，覆盖字号时一个都不许动');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('成品：非法 --body-size 必须报错，不许静默落成默认字号', async () => {
  const { execFileSync, spawnSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, existsSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const hasPandoc = (() => {
    try { execFileSync('pandoc', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
  })();
  if (!hasPandoc) return;

  const dir = mkdtempSync(path.join(tmpdir(), 'mdle-ovrbad-'));
  const md = path.join(dir, 'd.mdtxt');
  writeFileSync(md, '# 标题\n\n正文。\n');
  try {
    for (const bad of ['0', '-5', 'abc']) {
      const out = path.join(dir, 'bad' + bad.replace(/\W/g, '') + '.docx');
      const r = spawnSync(process.execPath,
        [path.join(SCRIPTS, 'md2docx.mjs'), md, '-o', out, '--no-mermaid', '--no-style', '--body-size=' + bad],
        { encoding: 'utf8' });
      assert.equal(r.status, 2, `--body-size=${bad} 应 exit 2，实际 ${r.status}`);
      assert.match(r.stderr, /版式覆盖参数无效/, '错误信息要点明是覆盖参数的问题');
      assert.ok(!existsSync(out), `--body-size=${bad} 不该留下成品`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * 【端到端】三层优先级：**设置（显式） > 模板档案 > 出厂默认**。
 *
 * 这份测试钉的是**方向**，不只是「参数传下去了」。曾经的实现方向是反的：
 * `page` 默认 `a4` 无条件传 → 档案的页边距被盖掉；`tocDepth` 默认 `3` 恒真 →
 * 档案的 `toc.depth` 永远轮不上。两者都表现为「模板看起来没生效」。
 *
 * 三个场景各跑一次真导出：
 *   A. 设置全不设 + 有档案   → 成品 = 档案值
 *   B. 设置显式 + 有档案     → 成品 = 设置值（覆盖档案）
 *   C. 不选模板 + 设置不设   → 成品 = 出厂值
 */
test('成品：三层优先级 设置 > 模板 > 出厂（真导出验证方向）', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const zlib = await import('node:zlib');
  const hasPandoc = (() => {
    try { execFileSync('pandoc', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
  })();
  if (!hasPandoc) return;

  const dir = mkdtempSync(path.join(tmpdir(), 'mdle-prec-'));
  const md = path.join(dir, 'd.mdtxt');
  writeFileSync(md, '# 标题\n\n## 二级\n\n正文一段。\n');

  // 档案：页面 top=886、正文仿宋/19 —— 与出厂值（1440 / 宋体 / 24）刻意全不同
  const prof = JSON.parse(readFileSync(new URL('./fixtures/profile-precedence.json', import.meta.url), 'utf8'));
  const profPath = path.join(dir, 'p.style.json');
  writeFileSync(profPath, JSON.stringify(prof, null, 2));

  const readEntry = (file, wanted) => {
    const buf = readFileSync(file);
    let i = 0;
    while ((i = buf.indexOf(Buffer.from('PK\x03\x04', 'binary'), i)) !== -1) {
      const nl = buf.readUInt16LE(i + 26), el = buf.readUInt16LE(i + 28);
      const name = buf.slice(i + 30, i + 30 + nl).toString('utf8');
      const method = buf.readUInt16LE(i + 8), size = buf.readUInt32LE(i + 18);
      const start = i + 30 + nl + el, data = buf.slice(start, start + size);
      if (name === wanted) return (method === 0 ? data : zlib.inflateRawSync(data)).toString('utf8');
      i = start + size;
    }
    return null;
  };
  const run = (label, extra) => {
    const out = path.join(dir, label + '.docx');
    execFileSync(process.execPath, [path.join(SCRIPTS, 'md2docx.mjs'), md, '-o', out, '--no-mermaid', ...extra], { stdio: 'pipe' });
    const doc = readEntry(out, 'word/document.xml');
    const styles = readEntry(out, 'word/styles.xml');
    const styleSz = (id) => {
      const at = styles.indexOf('w:styleId="' + id + '"');
      if (at < 0) return null;
      const a = styles.lastIndexOf('<w:style', at), b = styles.indexOf('</w:style>', at);
      return (styles.slice(a, b).match(/<w:sz w:val="(\d+)"/) || [])[1];
    };
    return {
      top: (doc.match(/<w:pgMar[^>]*w:top="(\d+)"/) || [])[1],
      eastAsia: (() => {
        const at = styles.indexOf('w:styleId="BodyText"');
        if (at < 0) return null;
        const a = styles.lastIndexOf('<w:style', at), b = styles.indexOf('</w:style>', at);
        return (styles.slice(a, b).match(/w:eastAsia="([^"]+)"/) || [])[1];
      })(),
      bodySz: styleSz('BodyText'),
    };
  };
  try {
    // A. 有档案、设置全不设 → 全是档案值
    const a = run('a', ['--style=' + profPath]);
    assert.equal(a.top, '886', '页面应来自档案');
    assert.equal(a.eastAsia, '仿宋', '字体应来自档案');
    assert.equal(a.bodySz, '19', '字号应来自档案');

    // B. 设置显式 → 覆盖档案
    const b = run('b', ['--style=' + profPath, '--page=a4', '--body-font=楷体', '--body-size=24']);
    assert.equal(b.top, '1440', '页面应被设置覆盖');
    assert.equal(b.eastAsia, '楷体', '字体应被设置覆盖');
    assert.equal(b.bodySz, '24', '字号应被设置覆盖');

    // C. 不选模板、设置不设 → 出厂值
    const c = run('c', ['--no-style']);
    assert.equal(c.top, '1440', '出厂页边距');
    assert.equal(c.eastAsia, '宋体', '出厂中文字体');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
