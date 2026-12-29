// scripts/docx2md.mjs —— 从已有 DOCX 转成可长期维护的 Markdown（与 md2docx.mjs 反向成对）
// 用法:
//   node docx2md.mjs <src.docx> [out.md] [--assets DIR] [--build DIR]
//        [--no-numbering] [--title T] [--version V] [--no-verify]
//        [--no-style] [--style-out FILE] [--no-todo] [--toc]
// 说明:
//   - 先把大纲级别/自动编号的标题修成 Heading 样式，再由 pandoc 转 GFM；
//   - 图片抽取后重命名为 assets/fig-<章>-<序>，Word 分页符还原为 <!-- pagebreak -->；
//   - 默认不生成文内目录；默认抽出同名 .style.json 供反向导出复用（--no-style 关闭）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parseArgs, flagOn, strOpt, assertNoBare } from './lib/args.mjs';
import { readZip, diagnoseUnreadableDocx, docxProtectionInfo } from './lib/zip.mjs';
import { extractDocxComments } from './lib/docx-comments.mjs';
import { isLocalImageAlt } from './lib/markdown-utils.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const NAMED = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

export function decodeHtmlEntities(text) {
  return String(text).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body) => {
    if (body[0] === '#') {
      const code = body[1].toLowerCase() === 'x'
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[body.toLowerCase()] ?? whole;
  });
}

function attr(attrs, name) {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(attrs);
  if (!match) return '';
  return decodeHtmlEntities(match[1] ?? match[2] ?? '');
}

function stripTags(html) {
  return decodeHtmlEntities(String(html).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function markdownImage(src, alt) {
  const rawAlt = isLocalImageAlt(alt) ? '' : String(alt ?? '');
  const cleanAlt = rawAlt
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\\/g, '\\\\')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
  const destination = /\s/.test(src) ? `<${src}>` : src;
  return `![${cleanAlt}](${destination})`;
}

/**
 * pandoc 的 GFM writer 会把带图注的图片输出成 <figure><img><figcaption>，
 * 无图注的也会退成 <img>。Markdown 可编辑源要的是标准 ![]() 图片语法，
 * 所以在进入 postprocess 之前先收回来（其他原始 HTML 保持不动）。
 */
export function normalizePandocImages(markdown) {
  let out = String(markdown).replace(
    /<figure\b[^>]*>\s*<img\b([^>]*)>\s*(?:<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>\s*)?<\/figure>/gi,
    (whole, attrs, caption) => {
      const src = attr(attrs, 'src');
      if (!src) return whole;
      const captionText = stripTags(caption ?? '');
      const rawAlt = attr(attrs, 'alt');
      const alt = rawAlt && !isLocalImageAlt(rawAlt) ? rawAlt : captionText;
      const image = markdownImage(src, alt);
      return captionText ? `${image}\n\n${captionText}` : image;
    },
  );
  out = out.replace(/<img\b([^>]*)>/gi, (whole, attrs) => {
    const src = attr(attrs, 'src');
    if (!src) return whole;
    return markdownImage(src, attr(attrs, 'alt'));
  });
  return out;
}

function main() {
  const { pos, opt, bare } = parseArgs(process.argv.slice(2), 'docx2md.mjs');
  assertNoBare(bare, 'docx2md.mjs');
  const src = pos[0];
  if (!src || !fs.existsSync(src)) {
    console.error('用法: node docx2md.mjs <src.docx> [out.md] [选项]');
    process.exit(2);
  }
  const out = path.resolve(pos[1] || path.basename(src).replace(/\.docx$/i, '') + '.mdtxt');
  const build = path.resolve(strOpt(opt, 'build', path.join(process.cwd(), 'build', 'docx2md')));
  const assets = path.resolve(strOpt(opt, 'assets', path.join(path.dirname(out), 'assets')));

  const run = (cmd, a, o = {}) => {
    console.log(`$ ${cmd} ${a.join(' ')}`.slice(0, 200));
    const r = spawnSync(cmd, a, {
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 128 * 1024 * 1024,
      ...o,
    });
    if (r.stdout) process.stdout.write(r.stdout);
    if (r.stderr) process.stderr.write(r.stderr);
    if (r.status !== 0) {
      console.error(`步骤失败：${cmd}（退出码 ${r.status}）`);
      process.exit(r.status || 1);
    }
    return r;
  };
  const cap = (cmd, a) => {
    console.log(`$ ${cmd} ${a.join(' ')}`.slice(0, 200));
    const r = spawnSync(cmd, a, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, windowsHide: true });
    if (r.status !== 0) {
      console.error(r.stdout || '', r.stderr || '', `步骤失败：${cmd}`);
      process.exit(r.status || 1);
    }
    return r.stdout;
  };

  // 0) 预检：先判断 docx 能否读、有没有「保护/加密」。
  //    - 密码加密 / RMS·IRM / 旧 .doc：读不出 zip，直接给出可行动的中文原因，
  //      不要等 pandoc 报一句 "not UTF-8 encoded" 让人猜；
  //    - documentProtection / writeProtection / readOnlyRecommended：内容没加密，
  //      pandoc 能读，继续导入，但提醒一句（编辑限制不会带到 Markdown）。
  {
    let buf;
    try {
      buf = fs.readFileSync(src);
    } catch (error) {
      const code = error && error.code ? error.code : 'read-failed';
      const reason = code === 'EACCES' || code === 'EPERM'
        ? '没有读取权限（文件夹/文件被 ACL 限制，或正被其他程序独占）'
        : code === 'EBUSY'
          ? '文件正被其他程序占用（可能正在 Word 里打开且未关闭）'
          : code === 'ENOENT'
            ? '文件不存在或还没下载到本地（OneDrive/SharePoint 仅在线文件需先同步到本机）'
            : code === 'EIO'
              ? '读取失败（存储介质或云同步占位文件未就绪）'
              : (error && error.message) || String(error);
      console.error(`❌ 无法读取 DOCX（${code}）：${reason}。请检查文件权限，或关闭占用它的程序后重试。`);
      process.exit(3);
    }
    let parts;
    try {
      parts = readZip(buf);
    } catch (error) {
      const code = error && error.code ? error.code : 'unreadable';
      const hint = diagnoseUnreadableDocx(buf);
      console.error(`❌ 无法读取 DOCX（${code}）：${hint ? hint.message : (error && error.message) || String(error)}`);
      process.exit(3);
    }
    const protection = docxProtectionInfo(parts);
    if (protection.documentProtection && protection.documentProtection.edit === 'readOnly') {
      console.log('ℹ 文档带只读编辑保护（documentProtection edit=readOnly，内容未加密）：继续导入；该限制不会写入 Markdown。');
    } else if (protection.documentProtection) {
      console.log(`ℹ 文档带编辑保护（documentProtection edit=${protection.documentProtection.edit}，内容未加密）：继续导入；该限制不会写入 Markdown。`);
    } else if (protection.writeProtection || protection.readOnlyRecommended) {
      console.log('ℹ 文档带写保护/只读建议（writeProtection / readOnlyRecommended，内容未加密）：继续导入。');
    } else if (protection.markAsFinal) {
      console.log('ℹ 文档被 Word 标记为最终状态（_MarkAsFinal，内容未加密）：继续导入。');
    }
  }

  fs.rmSync(build, { recursive: true, force: true });
  fs.mkdirSync(build, { recursive: true });

  // 1) 修标题结构（大纲级别 -> Heading 样式），并判断编号是自动还是手打
  const patchOut = cap(process.execPath, [path.join(HERE, 'patch-document-xml.mjs'), src, path.join(build, 'patched.docx')]);
  console.log(patchOut.trim());
  let meta = {};
  try { meta = JSON.parse(patchOut.trim().split('\n').pop()); } catch {}
  const numbering = flagOn(opt, 'no-numbering') || meta.numbering === 'literal' ? '0' : '1';

  // 2) pandoc 转 Markdown（gfm-tex_math_gfm：数学公式用 $...$ / $$...$$，不用围栏代码）
  const step1 = path.join(build, 'step1.md');
  run('pandoc', [
    path.join(build, 'patched.docx'),
    '-f', 'docx+styles', '-t', 'gfm-tex_math_gfm', '--wrap=none',
    // --track-changes=all：插入与删除都保留（删除在 normalize.lua 里转 ~~删线~~），
    // 默认 accept 会把整个删除段落直接吞掉，带修订的真实文档会大面积缺内容。
    '--track-changes=all',
    '--lua-filter=' + path.join(HERE, 'normalize.lua'),
    '--extract-media=' + path.join(build, 'media'),
    '-o', step1,
  ], { env: { ...process.env, MD_NUMBERING: numbering } });

  // 2b) pandoc 的 <figure>/<img> 收回标准 Markdown 图片语法
  const rawStep = fs.readFileSync(step1, 'utf8');
  const normalizedStep = normalizePandocImages(rawStep);
  if (normalizedStep !== rawStep) fs.writeFileSync(step1, normalizedStep);

  // 3) 后处理
  const pp = ['--in', step1, '--out', out, '--assets', assets, '--media', path.join(build, 'media', 'media'), '--docx', src];
  const title = strOpt(opt, 'title', null);
  const version = strOpt(opt, 'version', null);
  if (title) pp.push('--title=' + title);
  if (version) pp.push('--version=' + version);
  if (flagOn(opt, 'toc')) pp.push('--toc');
  if (flagOn(opt, 'no-todo')) pp.push('--no-todo');
  run(process.execPath, [path.join(HERE, 'postprocess.mjs'), ...pp]);

  // 4) 风格档案：从源 docx 抽一份，反向发布时用同一份，把 round-trip 风格漂移压到最小
  let stylePath = null;
  if (!flagOn(opt, 'no-style')) {
    stylePath = path.resolve(strOpt(opt, 'style-out', out.replace(/\.(mdtxt|md)$/i, '') + '.style.json'));
    const e = spawnSync(process.execPath, [path.join(HERE, 'extract-style.mjs'), src, '-o', stylePath], {
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 128 * 1024 * 1024,
    });
    if (e.status === 0) console.log('风格档案：' + stylePath);
    else { stylePath = null; console.log('⚠ 风格档案提取失败，反向发布时将用默认模板'); }
  }

  // 5) 结构自检 + 保真校验 + 编号体检（只报告，不自动改编号）
  run(process.execPath, [path.join(HERE, 'lint.mjs'), out]);
  {
    const n = spawnSync(process.execPath, [path.join(HERE, 'fix-numbering.mjs'), out], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
    const brief = (n.stdout || '').split('\n').filter((l) => /未发现编号问题|编号重复|跳号|缺编号|需人工确认|标题 \d+ 个/.test(l));
    if (brief.length) console.log('编号体检：' + brief.join(' / ').slice(0, 300));
    if (n.status === 1) console.log('  → 要修正：node "' + path.join(HERE, 'fix-numbering.mjs') + '" ' + out + '   （确认后加 --fix）');
  }
  if (!flagOn(opt, 'no-verify')) {
    const v = spawnSync(process.execPath, [path.join(HERE, 'verify.mjs'), src, out], {
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 128 * 1024 * 1024,
    });
    console.log((v.stdout || '') + (v.stderr || ''));
    if (v.status === 2) {
      console.error('❌ 保真校验不通过：疑似内容丢失（优先怀疑文本框 / SmartArt / 公式 / 分节符），别直接用这版');
      process.exit(2);
    }
    if (v.status === 1) console.log('⚠ 少量段落未命中：逐条确认是否可解释（交叉引用改写、转义差异属正常）。');
  }

  const reviewsOut = strOpt(opt, 'reviews', null);
  if (reviewsOut) {
    try {
      const threads = extractDocxComments(fs.readFileSync(src));
      const file = path.resolve(reviewsOut);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (fs.existsSync(file)) {
        try {
          const existing = JSON.parse(fs.readFileSync(file, 'utf8'));
          if (Array.isArray(existing?.threads) && existing.threads.length > 0) {
            fs.copyFileSync(file, `${file}.bak-${Date.now()}.json`);
          }
        } catch {
          fs.copyFileSync(file, `${file}.corrupt-${Date.now()}.json`);
        }
      }
      fs.writeFileSync(file, JSON.stringify({ version: 1, threads }, null, 2), 'utf8');
      if (threads.length > 0) console.log(`批注已导入：${threads.length} 条 → ${file}`);
    } catch (e) {
      console.error('批注抽取失败（不影响正文导入）：' + String(e.message || e));
    }
  }

  console.log(`\n完成：${out}`);
  if (stylePath) console.log(`发布时自动沿用风格档案：node ${path.join(HERE, 'md2docx.mjs')} ${out} -o 发布.docx --toc`);
  console.log(`中间产物：${build}（可整目录删除/加入 .gitignore）`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
