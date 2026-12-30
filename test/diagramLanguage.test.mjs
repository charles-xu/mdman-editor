import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fixtures/jsdom.mjs';

installDom();
import { allCompletions, completionsFor, contextCompletions, errorLineFromMessage, highlightDiagram, parseSnippet, plantumlErrorFromSvg, wordAtCaret } from '../dist/test/diagramLanguage.js';

test('mermaid 高亮区分关键字、箭头、注释和字符串', () => {
  const html = highlightDiagram('%% note\ngraph LR\n  A --> "B"', 'mermaid');
  assert.match(html, /<span class="tok-comment"[^>]*>%% note<\/span>/);
  assert.match(html, /<span class="tok-keyword"[^>]*>graph<\/span>/);
  assert.match(html, /<span class="tok-arrow"[^>]*>--&gt;<\/span>/);
  assert.match(html, /<span class="tok-string"[^>]*>"B"<\/span>/);
});

test('plantuml 高亮指令、关键字、箭头和注释', () => {
  const html = highlightDiagram("@startuml\n' hi\nAlice --> Bob : ok\n@enduml", 'plantuml');
  assert.match(html, /<span class="tok-keyword"[^>]*>@startuml<\/span>/);
  assert.match(html, /<span class="tok-comment"[^>]*>' hi<\/span>/);
  assert.match(html, /<span class="tok-arrow"[^>]*>--&gt;<\/span>/);
  assert.match(html, /<span class="tok-keyword"[^>]*>@enduml<\/span>/);
});

test('补全按前缀匹配两种语言', () => {
  assert.ok(completionsFor('mermaid', 'gr').some(item => item.label === 'graph TD'));
  assert.ok(completionsFor('plantuml', '@st').some(item => item.label === '@startuml'));
  assert.ok(completionsFor('plantuml', '-->').some(item => item.label === '-->'));
});

test('wordAtCaret 取到光标前的完整词/符号', () => {
  assert.deepEqual(wordAtCaret('graph LR\n  A --', 13), { from: 13, to: 15, text: '--' });
  assert.deepEqual(wordAtCaret('@start', 6), { from: 0, to: 6, text: '@start' });
});


test('parseSnippet 展开默认文本并把 $0 放到最后', () => {
  const parsed = parseSnippet('subgraph ${1:标题}\n  ${0}\nend');
  assert.equal(parsed.text, 'subgraph 标题\n  \nend');
  assert.deepEqual(parsed.stops.map(stop => stop.number), [1, 0]);
  assert.equal(parsed.text.slice(parsed.stops[0].start, parsed.stops[0].end), '标题');
  assert.equal(parsed.stops[1].start, parsed.text.indexOf('\nend'));
  assert.deepEqual(parseSnippet('plain text').stops, []);
});

test('Mermaid 图类型补全片段都能被 mermaid.parse 接受', async () => {
  const mermaid = (await import('mermaid')).default;
  mermaid.initialize({ startOnLoad: false });
  const cases = [
    ['graph TD', 'A --> B'],
    ['graph LR', 'A --> B'],
    ['flowchart TD', 'A --> B'],
    ['flowchart LR', 'A --> B'],
    ['sequenceDiagram', 'A->>B: hi'],
    ['classDiagram', 'class A'],
    ['stateDiagram-v2', '[*] --> S'],
    ['erDiagram', 'A ||--o{ B : has'],
    ['journey', 'title T\nsection S\ntask T: 5'],
    ['gantt', 'title T\ndateFormat YYYY-MM-DD\nsection S\ntask T: a1, 2026-01-01, 1d'],
    ['pie', 'title T\n"A": 1'],
    ['mindmap', 'root((中心))'],
    ['timeline', 'title T\n2026 : event'],
    ['gitGraph', 'commit'],
    ['quadrantChart', 'title T\nx-axis 0 --> 1\ny-axis 0 --> 1\nA: [0.5, 0.5]'],
    ['requirementDiagram', 'requirement R {\n  id: 1\n  text: t\n  risk: low\n  verifymethod: test\n}'],
  ];
  for (const [header, body] of cases) {
    const completion = completionsFor('mermaid', header).find(item => item.label === header);
    assert.ok(completion, `缺少图类型补全：${header}`);
    const text = `${parseSnippet(completion.insert).text}\n${body}`;
    await assert.doesNotReject(() => mermaid.parse(text), `插入的图类型应可解析：${header}`);
  }
});


test('所有补全片段都展开干净，多行模板都有占位符', () => {
  for (const language of ['mermaid', 'plantuml']) {
    const list = allCompletions(language);
    const labels = new Set();
    for (const item of list) {
      assert.ok(!labels.has(item.label), `${language} 重复标签：${item.label}`);
      labels.add(item.label);
      const parsed = parseSnippet(item.insert);
      assert.ok(!/\$\{?\d/.test(parsed.text), `${language} 片段残留占位符：${item.label}`);
      if (item.insert.includes('\n')) {
        assert.ok(parsed.stops.length > 0, `${language} 多行模板缺少占位符：${item.label}`);
      }
      if (/[\u4e00-\u9fff]/.test(item.insert)) {
        assert.ok(parsed.stops.length > 0, `${language} 含占位文字的模板缺少占位符：${item.label}`);
      }
    }
  }
});


test('contextCompletions 提取 Mermaid 已声明的参与者、节点和连线引用', () => {
  const source = 'sequenceDiagram\n  participant A as Alice\n  actor B\n  A->>B: hi\n  C[开始] --> D[结束]';
  const all = contextCompletions(source, 'mermaid', '');
  const labels = all.map(item => item.label);
  assert.ok(labels.includes('A') && labels.includes('B') && labels.includes('C') && labels.includes('D'));
  assert.match(all.find(item => item.label === 'A').detail, /Alice/);
  assert.deepEqual(contextCompletions(source, 'mermaid', 'al').map(item => item.label), []);
  assert.deepEqual(contextCompletions(source, 'mermaid', 'A').map(item => item.label), ['A']);
});

test('contextCompletions 提取 PlantUML 别名与引用，并支持中文前缀', () => {
  const source = '@startuml\nactor User as 用户\nparticipant "Web App" as Web\nUser -> Web : hi\n@enduml';
  const all = contextCompletions(source, 'plantuml', '');
  assert.ok(all.some(item => item.label === '用户' && item.detail.includes('User')));
  assert.ok(all.some(item => item.label === 'Web' && item.detail.includes('Web App')));
  assert.equal(contextCompletions(source, 'plantuml', '用').length, 1);
  assert.deepEqual(wordAtCaret('participant 用户', 15), { from: 12, to: 15, text: '用户' });
});


test('sequenceDiagram 不提示流程图专用箭头，改用时序图箭头', () => {
  const source = 'sequenceDiagram\n  A->>B: hi';
  const arrows = completionsFor('mermaid', '-', source).map(item => item.label);
  assert.ok(!arrows.includes('-.->'), 'sequenceDiagram 不应提示 -.->');
  assert.ok(!arrows.includes('==>'), 'sequenceDiagram 不应提示 ==>');
  assert.ok(arrows.includes('-->>'), '应提示虚线箭头 -->>');
  assert.ok(arrows.includes('-x'), '应提示时序图叉号箭头 -x');
});


test('不同图示类型按上下文过滤关键字补全', () => {
  const has = (language, source, prefix, label) =>
    completionsFor(language, prefix, source).some(item => item.label === label);
  assert.ok(has('mermaid', 'flowchart LR\n A-->B', 'su', 'subgraph'));
  assert.ok(!has('mermaid', 'flowchart LR\n A-->B', 'pa', 'participant'));
  assert.ok(!has('mermaid', 'flowchart LR\n A-->B', 'co', 'commit'));

  const seq = 'sequenceDiagram\n A->>B: hi';
  assert.ok(has('mermaid', seq, 'pa', 'participant'));
  assert.ok(has('mermaid', seq, 'lo', 'loop'));
  assert.ok(!has('mermaid', seq, 'su', 'subgraph'));
  assert.ok(!has('mermaid', seq, 'cl', 'classDef'));

  const cls = 'classDiagram\n class A';
  assert.ok(has('mermaid', cls, 'na', 'namespace'));
  assert.ok(has('mermaid', cls, '<<', '<<interface>>'));
  assert.ok(!has('mermaid', cls, 'pa', 'participant'));

  assert.ok(has('mermaid', 'gantt\n title T', 'ta', 'task'));
  assert.ok(!has('mermaid', 'gantt\n title T', 'pa', 'participant'));
  assert.ok(has('mermaid', 'erDiagram\n A ||--o{ B : has', 're', 'relationship'));
  assert.ok(!has('mermaid', 'erDiagram\n A ||--o{ B : has', 'pa', 'participant'));
  assert.ok(has('mermaid', 'gitGraph\n commit', 'co', 'commit'));
  assert.ok(!has('mermaid', 'gitGraph\n commit', 'pa', 'participant'));
  assert.ok(has('mermaid', 'C4Context\n Person(a,"A","B")', 'Pe', 'Person'));
  assert.ok(!has('mermaid', 'C4Context\n Person(a,"A","B")', 'pa', 'participant'));

  const plantSeq = '@startuml\nparticipant A\nA -> B : hi';
  assert.ok(has('plantuml', plantSeq, 'pa', 'participant'));
  assert.ok(has('plantuml', plantSeq, 'al', 'alt'));
  assert.ok(!has('plantuml', plantSeq, 'cl', 'class'));
  const plantClass = '@startuml\nclass A\nA --> B';
  assert.ok(has('plantuml', plantClass, 'cl', 'class'));
  assert.ok(has('plantuml', plantClass, 'ab', 'abstract'));
  assert.ok(!has('plantuml', plantClass, 'pa', 'participant'));
  const plantActivity = '@startuml\nstart\nif (x) then (y)\nendif';
  assert.ok(has('plantuml', plantActivity, 'st', 'start'));
  assert.ok(!has('plantuml', plantActivity, 'pa', 'participant'));
  assert.ok(has('plantuml', '@startmindmap\n* root', 'le', 'left side'));
  assert.ok(!has('plantuml', '@startmindmap\n* root', 'pa', 'participant'));
  assert.ok(has('plantuml', '@startgantt\nProject starts 2026-01-01', 'Pr', 'Project starts'));
  assert.ok(!has('plantuml', '@startgantt\nProject starts 2026-01-01', 'pa', 'participant'));
  assert.ok(has('plantuml', '@startuml\n', 'pa', 'participant'), '只写 @startuml 时仍应显示全部关键字');
});


test('从 Mermaid / PlantUML 错误消息中提取行号', () => {
  assert.equal(errorLineFromMessage('Parse error on line 3:\n...'), 3);
  assert.equal(errorLineFromMessage('Error line 2 in file'), 2);
  assert.equal(errorLineFromMessage('第 4 行语法错误'), 4);
  assert.equal(errorLineFromMessage('Syntax error without line'), null);
});


test('从 PlantUML 错误 SVG 中提取真实出错行', () => {
  const svg = '<svg><text>[From textarea (line 5) ]</text><text>Syntax Error?</text></svg>';
  assert.deepEqual(plantumlErrorFromSvg(svg), { line: 5 });
  assert.equal(plantumlErrorFromSvg('<svg><text>正常图</text></svg>'), null);
});
