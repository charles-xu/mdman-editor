/**
 * Synthetic flowchart exercising subgraphs, direction, classDef/class and
 * <br/> labels. Kept as a JS string so the test never depends on a local
 * Markdown file.
 */
export const SAMPLE_FLOWCHART = `flowchart TB
  subgraph W["窗口 A"]
    direction LR
    A1["起点"] --- A2["中间点"] --- A3["终点"]
  end

  subgraph C["窗口 B"]
    direction LR
    B1["开始"] --- B2["检查点"] --- B3["结束"]
  end

  R1["规则 1：起点 < 中间点 < 终点<br/>（示例说明一）"]
  R2["规则 2：开始 ≤ 检查点 ≤ 结束<br/>（示例说明二）"]

  W --> R1
  C --> R2

  classDef ok fill:#e7f7ec,stroke:#2f9e56,color:#14512c;
  classDef win fill:#fff7e6,stroke:#d9a441,color:#6b4a05;
  class R1,R2 ok;
  class W,C win;`;

/** Same diagram with suspect features peeled off, to bisect the failure. */
export const BISECT = [
  { label: '完整示例', source: SAMPLE_FLOWCHART },
  { label: '去掉 classDef/class', source: SAMPLE_FLOWCHART.replace(/\n\n  classDef[\s\S]*$/, '') },
  { label: '去掉 <br/>', source: SAMPLE_FLOWCHART.replace(/<br\/>/g, ' ') },
  { label: '去掉 subgraph 的 direction', source: SAMPLE_FLOWCHART.replace(/^\s*direction LR\n/gm, '') },
  { label: '去掉 subgraph', source: 'flowchart TB\n  A["a"] --> B["b"]' },
  { label: '最小 flowchart', source: 'flowchart TB\n  A --> B' },
];
