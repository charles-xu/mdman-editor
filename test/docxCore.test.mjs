import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  skillCandidates, findSkillScripts, validateTemplateName, listTemplates,
  buildExtractStyleArgs, buildMd2DocxArgs, parseExportReport, compareCounts, defaultOutputPath,
  checkFurniture, templateKey, parseTemplateKey, mergeTemplateLibraries, furnitureExpectation,
} from '../dist/test/docxCore.js';
import {
  globalTemplateFolder, projectTemplateFolder, shadowedTemplateNames,
} from '../dist/test/templateLocations.js';

const HOME = '/home/u';

test('内置管线优先：包内路径排在外部 skill 之前', () => {
  const list = skillCandidates('/mine/skill', HOME, '/ext/install');
  assert.equal(list[0], '/mine/skill');
  assert.ok(list.some(p => p.includes('/ext/install/resources/docx-pipeline')));
  const builtin = list.findIndex(p => p.includes('/ext/install/resources/docx-pipeline'));
  const external = list.findIndex(p => p.includes('pi-docx-markdown/skills/docx-markdown'));
  assert.ok(builtin !== -1 && external !== -1 && builtin < external, '包内管线必须先于外部 skill');
});

test('不配置、也不传包内路径时，回退到外部 skill 位置', () => {
  const list = skillCandidates('', HOME);
  assert.ok(list.every(p => p.length > 0));
  assert.ok(list.some(p => p.includes('.pi/agent/packages/pi-docx-markdown')));
  assert.ok(list.some(p => p.endsWith('.pi/agent/skills/docx-markdown')));
});

test('找到脚本目录，找不到返回 null', () => {
  const hit = findSkillScripts('', HOME, { existsSync: p => p.endsWith('md2docx.mjs') && p.includes('pi-docx-markdown') }, '/ext/install');
  assert.ok(hit);
  assert.match(hit.scriptsDir, /scripts$/);
  assert.ok(!hit.skillDir.endsWith('/scripts'));

  const missingExt = findSkillScripts('', HOME, { existsSync: p => p.includes('/ext/install/resources/docx-pipeline/scripts/md2docx.mjs') }, '/ext/install');
  assert.ok(missingExt, '扩展包里自带的就是默认管线，找不到应该命中不到别处');

  const miss = findSkillScripts('/nope', HOME, { existsSync: () => false }, '/ext/install');
  assert.equal(miss, null);
});

test('直接给 scripts 目录也能识别', () => {
  const hit = findSkillScripts('/x/scripts', HOME, { existsSync: p => p === '/x/scripts/md2docx.mjs' });
  assert.equal(hit?.scriptsDir, '/x/scripts');
});

test('模板名拒绝路径穿越', () => {
  for (const bad of ['../evil', '..\\evil', 'a/b', 'a\\b', '.', '..', '   ', 'a:b', 'a*b', 'x'.repeat(61)]) {
    assert.notEqual(validateTemplateName(bad), null, `应拒绝 ${JSON.stringify(bad)}`);
  }
  for (const good of ['公司规范', 'reference', 'A4-灰底', 'v1.2']) {
    assert.equal(validateTemplateName(good), null, `应接受 ${good}`);
  }
});

const folder = '/ws/.mdman/templates';
const makeFs = (files, dirs = [], dirEntries = {}) => ({
  // 目录必须精确匹配：用 startsWith 的话，把模板目录本身放进 dirs 后
  // 任何 `<目录>/<名字>.page` 都会被误判为存在，sidecar 检测就测不出东西了。
  existsSync: p => files.some(f => p === f || p.startsWith(f + '/')) || dirs.some(d => p === d) || (p in dirEntries),
  // 目录内容按 explicit 的 dirEntries 优先，否则从 files 推。listTemplates 对
  // `.page/` 是看里面有没有 header/footer 部件，不再是“目录存在就算有家具”。
  readdir: p => dirEntries[p] ?? files.filter(f => f.startsWith(p + '/')).map(f => f.slice(p.length + 1)),
  stat: () => ({ mtimeMs: 1 }),
});

test('模板清单识别 style.json 与 .page sidecar', () => {
  const files = [
    `${folder}/公司规范.style.json`,
    `${folder}/无装饰.style.json`,
    `${folder}/旧空壳.style.json`,
    `${folder}/README.md`,
  ];
  // 模板目录本身必须算“存在”，否则 listTemplates 一上来就返回空。
  const list = listTemplates(folder, makeFs(files, [folder, `${folder}/公司规范.page`, `${folder}/旧空壳.page`], {
    [`${folder}/公司规范.page`]: ['header1.xml', 'footer1.xml', 'styles.snippet.xml'],
    // 旧版本给无页眉页脚的源文档也造的空壳 sidecar（只有 theme1.xml/media）
    [`${folder}/旧空壳.page`]: ['theme1.xml', 'media'],
  }));
  assert.deepEqual(list.map(t => t.name), ['公司规范', '旧空壳', '无装饰']);
  const byName = Object.fromEntries(list.map(t => [t.name, t]));
  assert.equal(byName['公司规范'].hasFurniture, true);
  assert.equal(byName['无装饰'].hasFurniture, false, '没有 sidecar 就没有页眉页脚，必须如实报出');
  assert.equal(byName['无装饰'].pageDir, null);
  assert.equal(byName['旧空壳'].hasFurniture, false, '空壳 .page 目录里没有 header/footer 部件，不算有家具');
  assert.equal(byName['旧空壳'].pageDir, `${folder}/旧空壳.page`, '目录还在（删除模板时要连它一起清）');
});

test('目录不存在时返回空清单而不是抛错', () => {
  assert.deepEqual(listTemplates(folder, { existsSync: () => false, readdir: () => [], stat: () => ({ mtimeMs: 0 }) }), []);
});

test('抽档案的命令行', () => {
  const args = buildExtractStyleArgs({ scriptsDir: '/s/scripts', sourceDocx: '/in/a.docx', profileOut: '/out/a.style.json' });
  assert.deepEqual(args, ['/s/scripts/extract-style.mjs', '/in/a.docx', '-o', '/out/a.style.json']);
});

test('导出命令：选模板走 --style，不选模板显式 --no-style', () => {
  const withTemplate = buildMd2DocxArgs({
    scriptsDir: '/s/scripts', markdownPath: '/d/a.md', outputDocx: '/d/a.docx',
    profilePath: '/t/公司规范.style.json', toc: false,
  });
  assert.ok(withTemplate.includes('--style=/t/公司规范.style.json'));
  assert.ok(!withTemplate.includes('--no-style'));

  // 不指定模板时必须 --no-style，否则 md2docx 会静默捡起同名 .style.json，
  // 用户以为用了默认模板、实际用的是别的。
  const without = buildMd2DocxArgs({
    scriptsDir: '/s/scripts', markdownPath: '/d/a.md', outputDocx: '/d/a.docx',
    profilePath: null, toc: false,
  });
  assert.ok(without.includes('--no-style'));
});

test('导出命令：目录、页面、边距都传下去', () => {
  const args = buildMd2DocxArgs({
    scriptsDir: '/s/scripts', markdownPath: '/d/a.md', outputDocx: '/d/a.docx',
    profilePath: '/t/x.style.json', toc: true, tocDepth: 2, page: 'letter', margins: 'narrow',
  });
  assert.ok(args.includes('--toc'));
  assert.ok(args.includes('--toc-depth=2'));
  assert.ok(args.includes('--page=letter'));
  assert.ok(args.includes('--margins=narrow'));
  assert.ok(args.includes('--json'), '必须要 JSON 报告，不能解析人读文本');
});

test('导出命令：字体/字号覆盖只在设过时才传参', () => {
  const base = {
    scriptsDir: '/s/scripts', markdownPath: '/d/a.md', outputDocx: '/d/a.docx', profilePath: null, toc: false,
  };
  // 没设过 → 完全不出现在命令行里（报告里也就不会出现一条「覆盖记录」）。
  const none = buildMd2DocxArgs(base);
  for (const flag of ['--body-font', '--latin-font', '--heading-font', '--body-size']) {
    assert.ok(!none.some(a => a.startsWith(flag)), '没设置就不该传 ' + flag);
  }

  // 空串 / 0 = 「没设过」，与「设成了空」是同一件事，也不该传。
  const blank = buildMd2DocxArgs({ ...base, bodyFontEastAsia: '', bodyFontLatin: '', headingFontEastAsia: '', bodySizeHalfPt: 0 });
  for (const flag of ['--body-font', '--latin-font', '--heading-font', '--body-size']) {
    assert.ok(!blank.some(a => a.startsWith(flag)), '空值不该传 ' + flag);
  }

  // 真的设了 → 逐项传下去。
  const set = buildMd2DocxArgs({
    ...base, bodyFontEastAsia: '仿宋', bodyFontLatin: 'Consolas', headingFontEastAsia: '楷体', bodySizeHalfPt: 21,
  });
  assert.ok(set.includes('--body-font=仿宋'));
  assert.ok(set.includes('--latin-font=Consolas'));
  assert.ok(set.includes('--heading-font=楷体'));
  assert.ok(set.includes('--body-size=21'));

  // 只改一项：其余不出现在命令行。
  const onlyBody = buildMd2DocxArgs({ ...base, bodyFontEastAsia: '仿宋' });
  assert.ok(onlyBody.includes('--body-font=仿宋'));
  assert.ok(!onlyBody.some(a => a.startsWith('--body-size')), '没设字号就不该传 --body-size');
});

test('报告解析：非零退出、无 JSON、有警告都算失败', () => {
  const failed = parseExportReport('', 'boom', 1, '/o.docx');
  assert.equal(failed.ok, false);
  assert.equal(failed.stderr, 'boom');

  const noJson = parseExportReport('用法: node md2docx.mjs ...', '', 0, '/o.docx');
  assert.equal(noJson.ok, false);
  assert.match(noJson.stderr, /没有输出 JSON/);

  const warned = parseExportReport('{\n "warnings": ["表格列数不一致"] \n}', '', 0, '/o.docx');
  assert.equal(warned.ok, false, '技能文档明确说 warnings 必须为空再交付');
});

/**
 * 下面这段是 md2docx --json 的真实输出形状：前面有一行 `$ pandoc ...` 回显，
 * 而 pandoc 命令行里可能出现花括号。早先用 indexOf('{') 定位就撞在这里。
 */
const REAL_STDOUT = [
  '$ pandoc C:\\Users\\x\\body.mdtxt -f gfm-tex_math_dollars -t docx --reference-doc=r.docx -o 发布.docx',
  '{',
  ' "out": "D:\\\\发布.docx",',
  ' "bytes": 18353,',
  ' "markdown": { "headings": 4, "tables": 1, "images": 1, "mermaid": 1 },',
  ' "docx": { "headings": { "H1": 1, "H2": 3 }, "headingTotal": 4, "tables": 1, "media": 1, "page": "A4" },',
  ' "warnings": [],',
  ' "mermaid": { "blocks": 1, "rendered": 1, "failed": [], "images": ["assets/fig-02-1.png"] },',
  ' "pageFurniture": { "applied": true, "headers": ["header1.xml"], "footers": ["footer1.xml"], "theme": true, "sectPr": true, "background": true, "watermark": [] },',
  ' "pageBreaks": 1',
  '}',
  '',
].join('\n');

test('报告解析：真实输出（带 pandoc 回显行）', () => {
  const report = parseExportReport(REAL_STDOUT, '', 0, '/o.docx');
  assert.equal(report.ok, true, report.stderr ?? '');
  assert.equal(report.docx?.headingTotal, 4);
  assert.equal(report.source?.headings, 4);
  assert.equal(report.furniture?.applied, true);
  assert.equal(report.furniture?.background, true, '文档背景必须能从报告里读到');
  assert.deepEqual(report.furniture?.headers, ['header1.xml']);
  assert.equal(report.pageBreaks, 1);
});

/**
 * 回归：md2docx 现在会先打一段 preflight JSON（selfCheck: OK），echo pandoc
 * 命令行后，最后才打印完整报告。stdout 里有两个 JSON 对象。旧 locateJson 取
 * 第一个行首 `{` 到最后一个 `}`，会把两段加中间的 pandoc 回显一起切给
 * JSON.parse，于是带模板的导出全部误报「解析导出报告失败」→「页眉页脚没有
 * 正确注入」——而 docx 其实生成完好。
 */
const TWO_JSON_STDOUT = [
  '{',
  ' "out": "D:\\\\发布.docx",',
  ' "profile": "demo.style.json",',
  ' "profileHash": "abc123",',
  ' "bytes": 18353,',
  ' "patchedStyles": 47,',
  ' "selfCheck": "OK"',
  '}',
  '$ pandoc C:\\Users\\x\\body.mdtxt -f gfm-tex_math_dollars -t docx --reference-doc={模板}reference.docx -o 发布.docx',
  '{',
  ' "out": "D:\\\\发布.docx",',
  ' "bytes": 511271,',
  ' "title": "demo doc",',
  ' "markdown": { "headings": 5, "tables": 0, "images": 0, "mermaid": 0 },',
  ' "docx": { "headings": { "H2": 3, "H3": 1 }, "headingTotal": 4, "tables": 0, "media": 4 },',
  ' "warnings": [],',
  ' "mermaid": null,',
  ' "style": "demo",',
  ' "pageFurniture": { "applied": true, "headers": ["header1.xml"], "footers": ["footer1.xml"], "media": 5, "styles": 3, "theme": true, "sectPr": true, "background": true, "watermark": [] },',
  ' "pageBreaks": 0',
  '}',
].join('\n');

test('报告解析：模板导出（preflight + 最终报告两个 JSON，中间有 pandoc 回显）', () => {
  const report = parseExportReport(TWO_JSON_STDOUT, '', 0, '/o.docx');
  assert.equal(report.ok, true, report.stderr ?? '');
  assert.equal(report.docx?.headingTotal, 4, '必须解析到最终报告，而不是 preflight');
  assert.equal(report.source?.headings, 5);
  assert.equal(report.furniture?.applied, true, '页眉页脚必须能从模板导出报告里读到');
  assert.deepEqual(report.furniture?.headers, ['header1.xml']);
  assert.equal(report.pageBreaks, 0);
});

test('报告解析：只有 preflight 时拿不到 docx 计数（不能拿来核对）', () => {
  const report = parseExportReport(
    '{\n "out": "D:\\\\x.docx",\n "selfCheck": "OK"\n}',
    '',
    0,
    '/o.docx'
  );
  // preflight 段确实带 `out`，但没有 docx/pageFurniture 计数——最终报告才有。
  // 核对标题/表格、确认页眉页脚都依赖这些字段，缺了就不能当成功交付。
  assert.equal(report.docx, undefined);
});

test('计数比对用 headingTotal，不是 headings 对象', () => {
  const report = parseExportReport(REAL_STDOUT, '', 0, '/o.docx');
  assert.deepEqual(compareCounts(report), [], '一致时不应报问题');

  // 把 Word 侧标题数改小：必须报出来。旧实现读 docx.headings（是个对象）
  // 会 typeof 不等于 number 直接 skip，比对静默失效。
  const lost = { ...report, docx: { ...report.docx, headingTotal: 1 } };
  const problems = compareCounts(lost);
  assert.ok(problems.some(p => p.includes('标题')), JSON.stringify(problems));
});

test('mermaid 渲染失败必须报出来', () => {
  const failed = {
    ok: true, output: '/o.docx',
    docx: { headingTotal: 4, tables: 1 }, source: { headings: 4, tables: 1 },
    mermaid: { blocks: 3, rendered: 1, failed: ['图 2', '图 3'] },
  };
  const problems = compareCounts(failed);
  assert.ok(problems.some(p => p.includes('mermaid 渲染失败')), JSON.stringify(problems));

  const partial = { ...failed, mermaid: { blocks: 3, rendered: 2, failed: [] } };
  assert.ok(compareCounts(partial).some(p => p.includes('只渲染出')), '块数与出图数不一致要报');
});

test('页眉页脚背景注入检查', () => {
  const report = parseExportReport(REAL_STDOUT, '', 0, '/o.docx');
  assert.deepEqual(checkFurniture(report, true), []);
  assert.deepEqual(checkFurniture(report, false), [], '没选模板就不该要家具');

  const noFurniture = { ...report, furniture: { applied: false } };
  assert.equal(checkFurniture(noFurniture, true).length, 1);

  const noHeaders = { ...report, furniture: { applied: true, headers: [], footers: ['f.xml'], sectPr: true } };
  const problems = checkFurniture(noHeaders, true);
  assert.ok(problems.some(p => p.includes('页眉')), JSON.stringify(problems));

  const notWired = { ...report, furniture: { applied: true, headers: ['h.xml'], footers: ['f.xml'], sectPr: false } };
  assert.ok(checkFurniture(notWired, true).some(p => p.includes('sectPr')));

  assert.ok(checkFurniture({ ok: true, output: '/o' }, true).length > 0, '报告里没有 pageFurniture 字段要报错，不能默默通过');

  // 从一份干净 docx 建的模板没有 .page sidecar → 报告里 pageFurniture 是 null。
  // 这是**正常结果**，不是「注入失败」。以前这里会报错，把合法模板判成坏成品。
  assert.deepEqual(
    checkFurniture({ ok: true, output: '/o' }, true, false),
    [],
    '模板本来就没有页眉页脚时，pageFurniture 为 null 不算失败',
  );
  assert.deepEqual(
    checkFurniture(noFurniture, true, false),
    [],
    '同上：没有 sidecar 时 applied 非 true 也不该报',
  );

  // 只带页眉（没有页脚）的模板：模板本来就没页脚，成品没有页脚是正常结果。
  const headerOnly = { ...report, furniture: { applied: true, headers: ['header1.xml'], footers: [], sectPr: true } };
  assert.deepEqual(
    checkFurniture(headerOnly, true, { headers: true, footers: false }),
    [],
    '只带页眉的模板不该因为成品缺页脚被判失败',
  );
  assert.ok(
    checkFurniture(headerOnly, true, { headers: true, footers: true }).some(p => p.includes('页脚')),
    '模板本来就有页脚时，成品没有页脚仍要报',
  );
  // 只有页码页脚（无页眉）的模板，同理。
  const footerOnly = { ...report, furniture: { applied: true, headers: [], footers: ['footer1.xml'], sectPr: true } };
  assert.deepEqual(checkFurniture(footerOnly, true, { headers: false, footers: true }), []);

  // 只有背景的模板：要求背景真的应用。
  const bgOnly = { ...report, furniture: { applied: true, headers: [], footers: [], background: true, sectPr: false } };
  assert.deepEqual(checkFurniture(bgOnly, true, { headers: false, footers: false, background: true }), []);
  assert.ok(
    checkFurniture({ ...bgOnly, furniture: { ...bgOnly.furniture, background: false } }, true, { headers: false, footers: false, background: true })
      .some(p => p.includes('背景')),
  );
});

test('模板期望：按档案 pageFurniture 带什么查什么', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdman-expect-'));
  const write = (name, furniture) => {
    const profilePath = path.join(dir, `${name}.style.json`);
    fs.writeFileSync(profilePath, JSON.stringify({ pageFurniture: furniture }));
    return { name, profilePath, pageDir: null, hasFurniture: !!furniture?.parts?.length, mtimeMs: 1, scope: 'project' };
  };
  try {
    assert.equal(furnitureExpectation(null), false, '没选模板 = 不期待');
    assert.equal(furnitureExpectation(write('plain', { parts: [] })), false, '无页眉页脚 = 不期待');
    assert.deepEqual(
      furnitureExpectation(write('h', { parts: [{ name: 'header2.xml' }] })),
      { headers: true, footers: false, background: false },
      '只带页眉的模板只能要求页眉',
    );
    assert.deepEqual(
      furnitureExpectation(write('f', { parts: [{ name: 'footer1.xml' }] })),
      { headers: false, footers: true, background: false },
      '只带页脚的模板只能要求页脚',
    );
    assert.deepEqual(
      furnitureExpectation(write('hf', { parts: [{ name: 'header1.xml' }, { name: 'footer1.xml' }] })),
      { headers: true, footers: true, background: false },
    );
    assert.deepEqual(
      furnitureExpectation(write('bg', { parts: [], background: '<w:background w:color="FFFFFF"/>' })),
      { headers: false, footers: false, background: true },
      '只有背景也要期待背景',
    );
    const corrupt = { name: 'x', profilePath: path.join(dir, 'nope.style.json'), pageDir: null, hasFurniture: true, mtimeMs: 1, scope: 'project' };
    assert.equal(furnitureExpectation(corrupt), true, '档案读不出来但清单说有 sidecar：退回严格口径');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('默认输出路径与源同名同目录', () => {
  assert.equal(defaultOutputPath('/d/文档.md'), '/d/文档.docx');
  assert.equal(defaultOutputPath('/d/文档.mdtxt'), '/d/文档.docx');
});

/**
 * 模板库落点：两套库，**绝不能落 os.tmpdir()**。
 *
 * 全局库 = globalStorage（所有项目共享，新建模板默认落这里）；项目库 = 工作区
 * 根下的配置目录（随仓库提交）。从前的相对路径会拼到 `%TEMP%\.mlive\templates`：
 * 用户照文档去工作区里找找不到，而且 Windows 的 TEMP 会被清理 —— 模板连同
 * `.page` sidecar 一起无声消失。现在每一级都是持久位置。
 */
test('模板库落点：全局在 globalStorage，项目在工作区，都不用 TEMP', async () => {
  const os = await import('node:os');
  const pathMod = await import('node:path');
  const src = (await import('node:fs')).readFileSync(
    new URL('../src/extension/templateLocations.ts', import.meta.url), 'utf8',
  );
  assert.ok(!/tmpdir\(/.test(src), '模板库落点不许再出现 tmpdir()');

  const rel = '.mdman/templates';
  // 全局：相对路径挂在 globalStorage 下；没有 globalStorage 时退到 home。
  assert.equal(globalTemplateFolder('/g', rel), pathMod.join('/g', rel));
  assert.equal(globalTemplateFolder('/g', ''), pathMod.join('/g', rel), '空配置 = 默认相对目录');
  assert.ok(globalTemplateFolder(undefined, rel).startsWith(os.homedir()), '无 globalStorage 退到 home');
  assert.ok(!globalTemplateFolder(undefined, rel).includes(os.tmpdir()), '不能是 TEMP');
  assert.equal(globalTemplateFolder('/g', '/abs/x'), '/abs/x', '绝对路径照用');

  // 项目：相对路径挂在工作区根；没有工作区就没有项目库（不拿全局冒充）。
  assert.equal(projectTemplateFolder(rel, '/w'), pathMod.join('/w', rel));
  assert.equal(projectTemplateFolder(rel, undefined), null, '无工作区时项目库不存在');
  assert.equal(projectTemplateFolder('/abs/x', undefined), '/abs/x', '绝对路径不依赖工作区');
});

/**
 * 两套库合成一份清单：**项目优先**，同名全局模板被挡住并单独报出来。
 *
 * 为什么项目优先：项目库里的模板是给这个仓库写的、跟着文档一起走；机器上的
 * 全局模板只是「没更具体的东西时」的后备。反过来（全局优先）会让仓库里提交的
 * 模板被某个更早的全局副本悄悄盖掉 —— 导出用的就不是这份仓库的样式。
 *
 * 挡住不是要瞒着用户：`shadowedTemplateNames` 就是为了让对话框与管理界面
 * 把「全局库里有同名的那份，但没在用」说出来。
 */
test('模板清单：项目优先，同名全局模板被挡住并单独报出', () => {
  const mk = (scope, name) => ({ scope, name, profilePath: `/${scope}/${name}.style.json` });
  const global = [mk('global', '公司规范'), mk('global', '极简')];
  const project = [mk('project', '公司规范'), mk('project', '项目专用')];
  const merged = mergeTemplateLibraries(global, project);
  const keys = merged.map(t => `${t.scope}:${t.name}`);
  // 同名的那一个必须是项目库的副本 —— 这是「项目优先」的全部意义。
  assert.ok(keys.includes('project:公司规范'), `同名模板该用项目库的：${JSON.stringify(keys)}`);
  assert.ok(!keys.includes('global:公司规范'), `全局同名模板不该出现在清单里：${JSON.stringify(keys)}`);
  // 不同名的都还在，且菜单里按名字排开（不分成两块）。
  assert.ok(keys.includes('global:极简'));
  assert.ok(keys.includes('project:项目专用'));
  assert.deepEqual(
    merged.map(t => t.name),
    [...merged.map(t => t.name)].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')),
    '合并清单要按名字排序，否则下拉框像两块拼起来的'
  );
  assert.deepEqual(shadowedTemplateNames(global, project), ['公司规范']);
  assert.deepEqual(shadowedTemplateNames(global, []), [], '没有项目库时没有冲突');
  assert.deepEqual(shadowedTemplateNames([], project), [], '没有全局库时没有冲突');
});

/**
 * 模板身份是 `scope:name`，不是名字。
 *
 * 这套 key 从对话框的 `<select>` 一路回到宿主读盘：只按名字找的话，两套库里的
 * 同名模板会让「删除」删掉用户没看到的那个文件。
 */
test('模板身份：scope:name 能完整还原，非法 key 一律拒绝', () => {
  const key = templateKey({ scope: 'project', name: '公司规范' });
  assert.equal(key, 'project:公司规范');
  assert.deepEqual(parseTemplateKey(key), { scope: 'project', name: '公司规范' });
  for (const bad of ['公司规范', 'nope:x', ':x', 'global:', 'global:../evil', 'global:..']) {
    assert.equal(parseTemplateKey(bad), null, `应拒绝 key ${JSON.stringify(bad)}`);
  }
});

/**
 * 【不变量】所有版式参数走同一条优先级：**设置（显式设过） > 模板档案 > 出厂默认**。
 *
 * 判据只有一句：「没设过」就**不许出现在命令行里**。一旦某个参数把默认值当真值传下去，
 * md2docx 就会用它覆盖档案 —— 而用户以为自己什么都没改。
 *
 * 这条不变量是踩出来的：`tocDepth` 曾经 `get('tocDepth', 3)` + truthy 判断，
 * 默认值 3 恒真，档案里的 `toc.depth` 永远被盖掉；而同一份代码里 `page` / 字体字号
 * 已经改成「空值不传」了 —— 同一个函数里两种口径，光看代码很难发现。
 */
test('不变量：没设过的版式参数一律不出现在命令行里', () => {
  const base = {
    scriptsDir: '/s/scripts', markdownPath: '/d/a.md', outputDocx: '/d/a.docx', profilePath: '/t/x.style.json', toc: true,
  };
  // 「没设过」的表示：page/margins/字体 = 空串，tocDepth/bodySizeHalfPt = 0
  const unset = buildMd2DocxArgs({
    ...base, page: '', margins: '', tocDepth: 0,
    bodyFontEastAsia: '', bodyFontLatin: '', headingFontEastAsia: '', bodySizeHalfPt: 0,
  });
  for (const flag of ['--page', '--margins', '--toc-depth', '--body-font', '--latin-font', '--heading-font', '--body-size']) {
    assert.ok(!unset.some(a => a.startsWith(flag)), `没设过就不该传 ${flag}：${unset.join(' ')}`);
  }
  assert.ok(unset.includes('--toc'), '--toc 本身是布尔开关，不是「没设过」');

  // 每一项显式给了都必须传下去（不能反过来把用户的选择吞掉）
  const set = buildMd2DocxArgs({
    ...base, page: 'letter', margins: 'narrow', tocDepth: 2,
    bodyFontEastAsia: '仿宋', bodyFontLatin: 'Consolas', headingFontEastAsia: '楷体', bodySizeHalfPt: 21,
  });
  for (const flag of ['--page=letter', '--margins=narrow', '--toc-depth=2', '--body-font=仿宋', '--latin-font=Consolas', '--heading-font=楷体', '--body-size=21']) {
    assert.ok(set.includes(flag), `显式设过就必须传 ${flag}：${set.join(' ')}`);
  }
});
