import type { DiagramCompletion, DiagramLanguage } from './diagramTypes';

export const MERMAID_KEYWORDS = [
  // Diagram types
  'graph', 'flowchart', 'sequenceDiagram', 'classDiagram', 'classDiagram-v2', 'stateDiagram',
  'stateDiagram-v2', 'erDiagram', 'journey', 'gantt', 'pie', 'quadrantChart', 'requirementDiagram',
  'gitGraph', 'mindmap', 'timeline', 'zenuml', 'sankey-beta', 'xychart-beta', 'block-beta',
  'packet-beta', 'kanban', 'architecture-beta', 'radar-beta', 'C4Context', 'C4Container',
  'C4Component', 'C4Dynamic', 'C4Deployment',
  // Flowchart / common
  'subgraph', 'end', 'direction', 'classDef', 'class', 'style', 'linkStyle', 'click', 'call',
  'callback', 'href', 'tooltip', 'default', 'title', 'section', 'task', 'score', 'crit', 'done',
  'active', 'milestone', 'after', 'until', 'dateFormat', 'axisFormat', 'tickInterval', 'excludes',
  'includes', 'todayMarker', 'autonumber', 'activate', 'deactivate', 'participant', 'actor',
  'boundary', 'control', 'entity', 'database', 'collections', 'queue', 'box', 'create', 'destroy',
  'loop', 'alt', 'else', 'opt', 'par', 'and', 'critical', 'option', 'break', 'rect', 'note',
  'over', 'left of', 'right of', 'link', 'links', 'properties',
  // Class / state / ER
  'namespace', 'classDiagram', 'state', 'hide', 'show', 'PK', 'FK', 'UK', 'string', 'int',
  'float', 'boolean', 'date', 'datetime', 'text', 'blob',
  // Git / mindmap / timeline / quadrant / requirement
  'commit', 'branch', 'checkout', 'merge', 'cherry-pick', 'reset', 'tag', 'id', 'type', 'msg',
  'order', 'parent', 'root', 'icon', 'period', 'point', 'quadrant-1', 'quadrant-2', 'quadrant-3',
  'quadrant-4', 'x-axis', 'y-axis', 'requirement', 'functionalRequirement', 'interfaceRequirement',
  'performanceRequirement', 'physicalRequirement', 'designConstraint', 'element', 'contains',
  'copies', 'derives', 'satisfies', 'verifies', 'refines', 'traces', 'risk', 'verifymethod',
  'docref',
  // C4 / architecture / block / sankey / xychart / kanban / packet
  'Person', 'Person_Ext', 'System', 'System_Ext', 'SystemDb', 'Container', 'ContainerDb',
  'Component', 'ComponentDb', 'Boundary', 'Enterprise_Boundary', 'System_Boundary',
  'Container_Boundary', 'Rel', 'Rel_Back', 'Rel_Neighbor', 'UpdateRelStyle', 'UpdateLayoutConfig',
  'group', 'service', 'junction', 'in', 'left', 'right', 'top', 'bottom', 'columns', 'space',
  'bar', 'line', 'todo', 'doing', 'axis', 'curve', 'min', 'max',
];

export const PLANTUML_KEYWORDS = [
  // Preprocessor / document
  '@startuml', '@enduml', '!include', '!include_many', '!include_once', '!theme', '!define',
  '!function', '!procedure', '!startsub', '!endsub', '!if', '!else', '!endif', '!pragma', '!option',
  '!global', '!local', '!assert', '!printf', '!dump', '!log', 'title', 'caption', 'header', 'footer',
  'legend', 'endlegend', 'skinparam', 'hide', 'show', 'skin', 'scale', 'set separator',
  'left to right direction', 'top to bottom direction', 'allowmixing', 'newpage',
  // Sequence / common
  'actor', 'participant', 'boundary', 'control', 'entity', 'database', 'collections', 'queue',
  'as', 'autonumber', 'activate', 'deactivate', 'destroy', 'create', 'return', 'alt', 'else',
  'opt', 'loop', 'par', 'break', 'critical', 'group', 'end', 'note', 'over', 'left of', 'right of',
  'ref', 'box', 'together', 'stereotype', 'hide empty description', 'hide empty members',
  'hide circle', 'hide methods', 'hide fields', 'hide members', 'show stereotype',
  // Activity
  'start', 'stop', 'if', 'then', 'elseif', 'endif', 'while', 'endwhile', 'repeat', 'fork',
  'fork again', 'end fork', 'split', 'split again', 'end split', 'partition', 'swimlane', 'detach',
  'kill', 'backward', 'entry', 'exit', 'do',
  // Structure / component / deployment / usecase / object
  'package', 'component', 'interface', 'class', 'abstract', 'enum', 'annotation', 'struct',
  'protocol', 'exception', 'metaclass', 'node', 'cloud', 'folder', 'frame', 'artifact', 'card',
  'rectangle', 'hexagon', 'circle', 'person', 'stack', 'storage', 'agent', 'usecase', 'object',
  'map', 'json', 'entity', 'relationship', 'extends', 'implements', 'state', 'join', 'left side',
  'right side',
  // Mindmap / WBS / Salt / JSON / YAML
  '@startmindmap', '@endmindmap', '@startwbs', '@endwbs', '@startsalt', '@endsalt',
  '@startjson', '@endjson', '@startyaml', '@endyaml',
];

// Completion snippets are grouped by diagram family so the list stays reviewable.
const MERMAID_COMPLETIONS: DiagramCompletion[] = [
  // Diagram headers
  { label: 'graph TD', insert: 'graph TD', detail: '从上到下' },
  { label: 'graph TB', insert: 'graph TB', detail: '从上到下' },
  { label: 'graph LR', insert: 'graph LR', detail: '从左到右' },
  { label: 'graph RL', insert: 'graph RL', detail: '从右到左' },
  { label: 'graph BT', insert: 'graph BT', detail: '从下到上' },
  { label: 'flowchart TD', insert: 'flowchart TD', detail: '流程图' },
  { label: 'flowchart TB', insert: 'flowchart TB', detail: '流程图' },
  { label: 'flowchart LR', insert: 'flowchart LR', detail: '流程图' },
  { label: 'flowchart RL', insert: 'flowchart RL', detail: '流程图' },
  { label: 'flowchart BT', insert: 'flowchart BT', detail: '流程图' },
  { label: 'sequenceDiagram', insert: 'sequenceDiagram', detail: '时序图' },
  { label: 'classDiagram', insert: 'classDiagram', detail: '类图' },
  { label: 'stateDiagram-v2', insert: 'stateDiagram-v2', detail: '状态图' },
  { label: 'erDiagram', insert: 'erDiagram', detail: 'ER 图' },
  { label: 'journey', insert: 'journey', detail: '用户旅程' },
  { label: 'gantt', insert: 'gantt', detail: '甘特图' },
  { label: 'pie', insert: 'pie', detail: '饼图' },
  { label: 'quadrantChart', insert: 'quadrantChart', detail: '象限图' },
  { label: 'requirementDiagram', insert: 'requirementDiagram', detail: '需求图' },
  { label: 'gitGraph', insert: 'gitGraph', detail: 'Git 图' },
  { label: 'mindmap', insert: 'mindmap', detail: '思维导图' },
  { label: 'timeline', insert: 'timeline', detail: '时间线' },
  { label: 'zenuml', insert: 'zenuml', detail: 'ZenUML' },
  { label: 'sankey-beta', insert: 'sankey-beta', detail: '桑基图' },
  { label: 'xychart-beta', insert: 'xychart-beta', detail: 'XY 图' },
  { label: 'block-beta', insert: 'block-beta', detail: '块图' },
  { label: 'packet-beta', insert: 'packet-beta', detail: '报文图' },
  { label: 'kanban', insert: 'kanban', detail: '看板' },
  { label: 'architecture-beta', insert: 'architecture-beta', detail: '架构图' },
  { label: 'radar-beta', insert: 'radar-beta', detail: '雷达图' },
  { label: 'C4Context', insert: 'C4Context', detail: 'C4 上下文' },
  { label: 'C4Container', insert: 'C4Container', detail: 'C4 容器' },
  { label: 'C4Component', insert: 'C4Component', detail: 'C4 组件' },
  // Flowchart structure
  { label: 'subgraph', insert: 'subgraph ${1:标题}\n  ${0}\nend', detail: '子图' },
  { label: 'end', insert: 'end', detail: '结束' },
  { label: 'direction LR', insert: 'direction LR', detail: '子图方向' },
  { label: 'direction TB', insert: 'direction TB', detail: '子图方向' },
  { label: 'classDef', insert: 'classDef ${1:name} fill:#e8f0fe,stroke:#4a6fa5', detail: '定义样式类' },
  { label: 'class', insert: 'class ${1:A,B} ${2:className}', detail: '应用样式类' },
  { label: 'style', insert: 'style ${1:A} fill:#e8f0fe,stroke:#4a6fa5', detail: '节点样式' },
  { label: 'linkStyle', insert: 'linkStyle ${1:0} stroke:#4a6fa5', detail: '连线样式' },
  { label: 'click', insert: 'click ${1:A} href "${2:https://example.com}"', detail: '点击跳转' },
  { label: '%%', insert: '%% ${1:注释}', detail: '注释' },
  // Sequence
  { label: 'participant', insert: 'participant ${1:参与者}', detail: '参与者' },
  { label: 'actor', insert: 'actor ${1:用户}', detail: '角色' },
  { label: 'boundary', insert: 'boundary ${1:边界}', detail: '边界' },
  { label: 'control', insert: 'control ${1:控制}', detail: '控制' },
  { label: 'entity', insert: 'entity ${1:实体}', detail: '实体' },
  { label: 'database', insert: 'database ${1:数据库}', detail: '数据库' },
  { label: 'collections', insert: 'collections ${1:集合}', detail: '集合' },
  { label: 'queue', insert: 'queue ${1:队列}', detail: '队列' },
  { label: 'autonumber', insert: 'autonumber', detail: '自动编号' },
  { label: 'activate', insert: 'activate ${1:A}', detail: '激活生命线' },
  { label: 'deactivate', insert: 'deactivate ${1:参与者}', detail: '取消激活' },
  { label: 'loop', insert: 'loop ${1:条件}\n  ${0}\nend', detail: '循环' },
  { label: 'alt', insert: 'alt ${1:条件}\n  ${2:}\nelse ${3:否则}\n  ${0}\nend', detail: '条件分支' },
  { label: 'opt', insert: 'opt ${1:条件}\n  ${0}\nend', detail: '可选分支' },
  { label: 'par', insert: 'par ${1:并行}\n  ${2:}\nand ${3:另一分支}\n  ${0}\nend', detail: '并行' },
  { label: 'critical', insert: 'critical ${1:关键步骤}\n  ${0}\nend', detail: '关键区域' },
  { label: 'break', insert: 'break ${1:条件}\n  ${0}\nend', detail: '中断' },
  { label: 'rect', insert: 'rect rgb(${1:240}, ${2:248}, ${3:255})\n  ${0}\nend', detail: '背景区域' },
  { label: 'note', insert: 'note ${1:right of A}: ${2:说明}', detail: '备注' },
  { label: 'note over', insert: 'note over ${1:A,B}: ${2:说明}', detail: '跨对象备注' },
  { label: 'box', insert: 'box ${1:分组}\n  participant ${2:A}\nend', detail: '参与者分组' },
  // Class / state / ER
  { label: 'namespace', insert: 'namespace ${1:命名空间} {\n  ${0}\n}', detail: '命名空间' },
  { label: 'state', insert: 'state ${1:状态} {\n  ${0}\n}', detail: '状态' },
  { label: '<<interface>>', insert: '<<interface>>', detail: '接口标记' },
  { label: '<<abstract>>', insert: '<<abstract>>', detail: '抽象标记' },
  { label: '<<enumeration>>', insert: '<<enumeration>>', detail: '枚举标记' },
  { label: 'relationship', insert: '${1:A} ||--o{ ${2:B} : ${3:拥有}', detail: 'ER 关系' },
  { label: 'PK', insert: '${1:string} ${2:name} PK', detail: '主键字段' },
  { label: 'FK', insert: '${1:string} ${2:name} FK', detail: '外键字段' },
  // Gantt / journey / pie / git / timeline / quadrant / requirement
  { label: 'title', insert: 'title ${1:标题}', detail: '标题' },
  { label: 'section', insert: 'section ${1:阶段}', detail: '阶段/分组' },
  { label: 'task', insert: 'task ${1:任务名} :a1, ${2:2026-01-01}, ${3:3d}', detail: '任务' },
  { label: 'milestone', insert: 'milestone ${1:里程碑} :m1, ${2:2026-01-10}, 0d', detail: '里程碑' },
  { label: 'dateFormat', insert: 'dateFormat YYYY-MM-DD', detail: '日期格式' },
  { label: 'axisFormat', insert: 'axisFormat %m-%d', detail: '坐标轴格式' },
  { label: 'commit', insert: 'commit id: "${1:说明}"', detail: 'Git 提交' },
  { label: 'branch', insert: 'branch ${1:分支名}', detail: 'Git 分支' },
  { label: 'checkout', insert: 'checkout ${1:分支名}', detail: '切换分支' },
  { label: 'merge', insert: 'merge ${1:分支名}', detail: '合并分支' },
  { label: 'tag', insert: 'tag ${1:v1.0.0}', detail: '标签' },
  { label: 'root', insert: 'root((${1:中心主题}))', detail: '思维导图根节点' },
  { label: 'x-axis', insert: 'x-axis ${1:低} --> ${2:高}', detail: 'X 轴' },
  { label: 'y-axis', insert: 'y-axis ${1:低} --> ${2:高}', detail: 'Y 轴' },
  { label: 'point', insert: '${1:数据点}: [${2:0.5}, ${3:0.5}]', detail: '象限点' },
  { label: 'requirement', insert: 'requirement ${1:需求名} {\n  id: ${2:1}\n  text: ${3:描述}\n  risk: low\n  verifymethod: test\n}', detail: '需求' },
  { label: 'element', insert: 'element ${1:元素名} {\n  type: ${2:类型}\n}', detail: '需求元素' },
  // C4
  { label: 'Person', insert: 'Person(${1:alias}, "${2:名称}", "${3:描述}")', detail: 'C4 人物' },
  { label: 'System', insert: 'System(${1:alias}, "${2:系统}", "${3:描述}")', detail: 'C4 系统' },
  { label: 'Container', insert: 'Container(${1:alias}, "${2:容器}", "${3:技术}", "${4:描述}")', detail: 'C4 容器' },
  { label: 'Component', insert: 'Component(${1:alias}, "${2:组件}", "${3:技术}", "${4:描述}")', detail: 'C4 组件' },
  { label: 'Rel', insert: 'Rel(${1:from}, ${2:to}, "${3:关系}")', detail: 'C4 关系' },
  // Operators
  { label: '-->', insert: '-->', detail: '有向连接' },
  { label: '---', insert: '---', detail: '无向连接' },
  { label: '-.->', insert: '-.->', detail: '虚线连接' },
  { label: '==>', insert: '==>', detail: '粗连接' },
  { label: '-->|label|', insert: '-->|${1:label}| ', detail: '带标签连接' },
  { label: '-->>', insert: '-->>', detail: '时序返回' },
  { label: '->>', insert: '->>', detail: '时序消息' },
  { label: '--x', insert: '--x', detail: '带叉连接' },
  { label: '--o', insert: '--o', detail: '带圆连接' },
  { label: '--|>', insert: '--|>', detail: '继承/实现' },
  { label: '*--', insert: '*--', detail: '组合关系' },
  { label: 'o--', insert: 'o--', detail: '聚合关系' },
  { label: '..>', insert: '..>', detail: '依赖' },
  // Additional diagram-specific keywords
  { label: 'showData', insert: 'showData', detail: '显示数值' },
  { label: 'period', insert: 'period ${1:2026}', detail: '时间段' },
  { label: 'cherry-pick', insert: 'cherry-pick id: "${1:commit}"', detail: 'Git 拣选' },
  { label: 'reset', insert: 'reset ${1:main}', detail: 'Git 重置' },
  { label: 'bar', insert: 'bar ${1:系列}', detail: '柱状系列' },
  { label: 'line', insert: 'line ${1:系列}', detail: '折线系列' },
  { label: 'columns', insert: 'columns ${1:3}', detail: '块图列数' },
  { label: 'block', insert: 'block:${1:名称}', detail: '块' },
  { label: 'space', insert: 'space', detail: '空白块' },
  { label: 'group', insert: 'group ${1:组}', detail: '架构分组' },
  { label: 'service', insert: 'service ${1:服务}(icon)', detail: '架构服务' },
  { label: 'junction', insert: 'junction ${1:节点}', detail: '架构连接点' },
  { label: 'in', insert: 'in ${1:方向}', detail: '架构方向' },
  { label: 'todo', insert: 'todo[${1:待办}]', detail: '看板列' },
  { label: 'doing', insert: 'doing[${1:进行中}]', detail: '看板列' },
  { label: 'done', insert: 'done[${1:已完成}]', detail: '看板列' },
];

const SEQUENCE_ARROWS: DiagramCompletion[] = [
  { label: '->>', insert: '->>', detail: '实线箭头' },
  { label: '-->>', insert: '-->>', detail: '虚线箭头' },
  { label: '->', insert: '->', detail: '实线' },
  { label: '-->', insert: '-->', detail: '虚线' },
  { label: '-x', insert: '-x', detail: '实线叉' },
  { label: '--x', insert: '--x', detail: '虚线叉' },
  { label: '-)', insert: '-)', detail: '实线开放箭头' },
  { label: '--)', insert: '--)', detail: '虚线开放箭头' },
];

const PLANTUML_COMPLETIONS: DiagramCompletion[] = [
  // Document / preprocessor
  { label: '@startuml', insert: '@startuml\n${1:}\n@enduml', detail: '图块开始' },
  { label: '@enduml', insert: '@enduml', detail: '图块结束' },
  { label: '!include', insert: '!include ${1:文件.puml}', detail: '包含文件' },
  { label: '!include_once', insert: '!include_once ${1:文件.puml}', detail: '仅包含一次' },
  { label: '!theme', insert: '!theme ${1:主题}', detail: '主题' },
  { label: '!define', insert: '!define ${1:名称} ${2:值}', detail: '定义宏' },
  { label: '!function', insert: '!function ${1:名称}(${2:参数})', detail: '函数' },
  { label: '!procedure', insert: '!procedure ${1:名称}(${2:参数})', detail: '过程' },
  { label: '!if', insert: '!if ${1:条件}\n  ${2:}\n!else\n  ${3:}\n!endif', detail: '预处理条件' },
  { label: 'title', insert: 'title ${1:标题}', detail: '标题' },
  { label: 'caption', insert: 'caption ${1:说明}', detail: '说明' },
  { label: 'header', insert: 'header ${1:页眉}', detail: '页眉' },
  { label: 'footer', insert: 'footer ${1:页脚}', detail: '页脚' },
  { label: 'legend', insert: 'legend\n  ${0}\nendlegend', detail: '图例' },
  { label: 'skinparam', insert: 'skinparam ${1:参数} ${2:值}', detail: '样式参数' },
  { label: 'skinparam backgroundColor', insert: 'skinparam backgroundColor #FFFFFF', detail: '背景色' },
  { label: 'skinparam defaultFontName', insert: 'skinparam defaultFontName "Microsoft YaHei"', detail: '字体' },
  { label: 'skinparam roundcorner', insert: 'skinparam roundcorner 8', detail: '圆角' },
  { label: 'skinparam shadowing', insert: 'skinparam shadowing false', detail: '阴影' },
  { label: 'hide', insert: 'hide ${1:元素}', detail: '隐藏元素' },
  { label: 'show', insert: 'show ${1:元素}', detail: '显示元素' },
  { label: 'left to right direction', insert: 'left to right direction', detail: '从左到右布局' },
  { label: 'top to bottom direction', insert: 'top to bottom direction', detail: '从上到下布局' },
  { label: 'scale', insert: 'scale ${1:1}', detail: '缩放' },
  { label: 'set separator', insert: 'set separator ${1:;}', detail: '分隔符' },
  { label: 'newpage', insert: 'newpage', detail: '分页' },
  // Sequence
  { label: 'participant', insert: 'participant ${1:参与者}', detail: '参与者' },
  { label: 'actor', insert: 'actor ${1:用户}', detail: '角色' },
  { label: 'boundary', insert: 'boundary ${1:边界}', detail: '边界' },
  { label: 'control', insert: 'control ${1:控制}', detail: '控制' },
  { label: 'entity', insert: 'entity ${1:实体}', detail: '实体' },
  { label: 'database', insert: 'database ${1:数据库}', detail: '数据库' },
  { label: 'collections', insert: 'collections ${1:集合}', detail: '集合' },
  { label: 'queue', insert: 'queue ${1:队列}', detail: '队列' },
  { label: 'as', insert: 'as ${1:别名}', detail: '别名' },
  { label: 'autonumber', insert: 'autonumber', detail: '自动编号' },
  { label: 'activate', insert: 'activate ${1:参与者}', detail: '激活' },
  { label: 'deactivate', insert: 'deactivate ${1:参与者}', detail: '取消激活' },
  { label: 'create', insert: 'create ${1:参与者}', detail: '创建生命线' },
  { label: 'destroy', insert: 'destroy ${1:参与者}', detail: '销毁生命线' },
  { label: 'return', insert: 'return ${1:结果}', detail: '返回' },
  { label: 'box', insert: 'box ${1:分组}\n  participant ${2:A}\nend box', detail: '参与者分组' },
  { label: 'alt', insert: 'alt ${1:条件}\n  ${2:}\nelse ${3:否则}\n  ${0}\nend', detail: '条件分支' },
  { label: 'opt', insert: 'opt ${1:条件}\n  ${0}\nend', detail: '可选分支' },
  { label: 'loop', insert: 'loop ${1:条件}\n  ${0}\nend', detail: '循环' },
  { label: 'par', insert: 'par ${1:并行}\n  ${2:}\nelse ${3:另一分支}\n  ${0}\nend', detail: '并行' },
  { label: 'break', insert: 'break ${1:条件}\n  ${0}\nend', detail: '中断' },
  { label: 'critical', insert: 'critical ${1:关键步骤}\n  ${0}\nend', detail: '关键区域' },
  { label: 'group', insert: 'group ${1:分组}\n  ${0}\nend', detail: '分组' },
  { label: 'note left', insert: 'note left: ${1:说明}', detail: '左侧备注' },
  { label: 'note right', insert: 'note right: ${1:说明}', detail: '右侧备注' },
  { label: 'note over', insert: 'note over ${1:A}: ${2:说明}', detail: '跨对象备注' },
  { label: 'ref over', insert: 'ref over ${1:A}: ${2:引用}', detail: '引用' },
  // Activity
  { label: 'start', insert: 'start', detail: '开始' },
  { label: 'stop', insert: 'stop', detail: '结束' },
  { label: 'if', insert: 'if (${1:条件}) then (${2:是})\n  ${3:}\nelse (${4:否})\n  ${0}\nendif', detail: '条件分支' },
  { label: 'elseif', insert: 'elseif (${1:条件}) then (${2:是})', detail: '否则如果' },
  { label: 'else', insert: 'else (${1:否})', detail: '否则' },
  { label: 'endif', insert: 'endif', detail: '结束条件' },
  { label: 'while', insert: 'while (${1:条件})\n  ${0}\nendwhile', detail: '循环' },
  { label: 'repeat', insert: 'repeat\n  ${1:}\nrepeat while (${2:条件})', detail: '重复' },
  { label: 'fork', insert: 'fork\n  ${1:}\nfork again\n  ${0}\nend fork', detail: '并行分支' },
  { label: 'split', insert: 'split\n  ${1:}\nsplit again\n  ${0}\nend split', detail: '分割' },
  { label: 'partition', insert: 'partition ${1:分区} {\n  ${0}\n}', detail: '分区' },
  { label: 'swimlane', insert: '|${1:泳道}|', detail: '泳道' },
  { label: 'detach', insert: 'detach', detail: '分离' },
  // Class / object / component / deployment
  { label: 'class', insert: 'class ${1:类名} {\n  ${0}\n}', detail: '类' },
  { label: 'abstract', insert: 'abstract class ${1:类名} {\n  ${0}\n}', detail: '抽象类' },
  { label: 'interface', insert: 'interface ${1:接口名} {\n  ${0}\n}', detail: '接口' },
  { label: 'enum', insert: 'enum ${1:枚举名} {\n  ${0}\n}', detail: '枚举' },
  { label: 'annotation', insert: 'annotation ${1:注解}', detail: '注解' },
  { label: 'struct', insert: 'struct ${1:结构体} {\n  ${0}\n}', detail: '结构体' },
  { label: 'entity {}', insert: 'entity ${1:实体} {\n  ${0}\n}', detail: '实体（含成员）' },
  { label: 'package', insert: 'package ${1:包} {\n  ${0}\n}', detail: '包' },
  { label: 'component', insert: 'component ${1:组件}', detail: '组件' },
  { label: 'node', insert: 'node ${1:节点}', detail: '节点' },
  { label: 'cloud', insert: 'cloud ${1:云}', detail: '云' },
  { label: 'folder', insert: 'folder ${1:文件夹}', detail: '文件夹' },
  { label: 'frame', insert: 'frame ${1:框架}', detail: '框架' },
  { label: 'artifact', insert: 'artifact ${1:制品}', detail: '制品' },
  { label: 'card', insert: 'card ${1:卡片}', detail: '卡片' },
  { label: 'rectangle', insert: 'rectangle ${1:矩形}', detail: '矩形' },
  { label: 'circle', insert: 'circle ${1:圆形}', detail: '圆形' },
  { label: 'person', insert: 'person ${1:人物}', detail: '人物' },
  { label: 'usecase', insert: 'usecase ${1:用例}', detail: '用例' },
  { label: 'object', insert: 'object ${1:对象}', detail: '对象' },
  { label: 'map', insert: 'map ${1:映射} {\n  ${0}\n}', detail: '映射' },
  { label: 'state', insert: 'state ${1:状态} {\n  ${0}\n}', detail: '状态' },
  { label: 'together', insert: 'together {\n  ${0}\n}', detail: '组合布局' },
  { label: 'hide empty members', insert: 'hide empty members', detail: '隐藏空成员' },
  { label: 'hide circle', insert: 'hide circle', detail: '隐藏类图圆标' },
  { label: 'show stereotype', insert: 'show stereotype', detail: '显示构造型' },
  // Mindmap / WBS / Salt / JSON / YAML
  { label: '@startmindmap', insert: '@startmindmap\n* ${1:中心主题}\n** ${2:分支}\n@endmindmap', detail: '思维导图' },
  { label: '@startwbs', insert: '@startwbs\n* ${1:根节点}\n** ${2:子节点}\n@endwbs', detail: 'WBS' },
  { label: '@startsalt', insert: '@startsalt\n{\n  ${0}\n}\n@endsalt', detail: 'Salt UI' },
  { label: '@startjson', insert: '@startjson\n{\n  ${0}\n}\n@endjson', detail: 'JSON 图' },
  { label: '@startyaml', insert: '@startyaml\n${1:}\n@endyaml', detail: 'YAML 图' },
  { label: 'left side', insert: 'left side', detail: '思维导图左侧' },
  { label: 'right side', insert: 'right side', detail: '思维导图右侧' },
  // Operators
  { label: '-->', insert: '-->', detail: '有向连接' },
  { label: '->', insert: '->', detail: '连接' },
  { label: '..>', insert: '..>', detail: '虚线依赖' },
  { label: '--|>', insert: '--|>', detail: '继承' },
  { label: '..|>', insert: '..|>', detail: '实现' },
  { label: '*--', insert: '*--', detail: '组合关系' },
  { label: 'o--', insert: 'o--', detail: '聚合关系' },
  { label: '--', insert: '--', detail: '无向连接' },
  { label: '||--o{', insert: '||--o{', detail: 'ER 一对多' },
  { label: '}o--||', insert: '}o--||', detail: 'ER 多对一' },
  // Colors
  { label: '#red', insert: '#red', detail: '红色' },
  { label: '#blue', insert: '#blue', detail: '蓝色' },
  { label: '#green', insert: '#green', detail: '绿色' },
  { label: '#orange', insert: '#orange', detail: '橙色' },
  { label: '#purple', insert: '#purple', detail: '紫色' },
  { label: '#gray', insert: '#gray', detail: '灰色' },
  { label: '#lightblue', insert: '#lightblue', detail: '浅蓝' },
  { label: '#lightgray', insert: '#lightgray', detail: '浅灰' },
  // Additional diagram-specific keywords
  { label: '@startgantt', insert: '@startgantt\n${1:}\n@endgantt', detail: '甘特图' },
  { label: '@endgantt', insert: '@endgantt', detail: '甘特图结束' },
  { label: 'Project starts', insert: 'Project starts ${1:2026-01-01}', detail: '甘特开始' },
  { label: '[task]', insert: '[${1:任务}] starts ${2:2026-01-01} and ends ${3:2026-01-05}', detail: '甘特任务' },
  { label: '@startchen', insert: '@startchen\n${1:}\n@endchen', detail: 'Chen ER 图' },
  { label: '@endchen', insert: '@endchen', detail: 'Chen ER 结束' },
  { label: '@startditaa', insert: '@startditaa\n${1:}\n@endditaa', detail: 'Ditaa 图' },
  { label: '@endditaa', insert: '@endditaa', detail: 'Ditaa 结束' },
  { label: 'robust', insert: 'robust ${1:信号}', detail: '时序波形' },
  { label: 'concise', insert: 'concise ${1:信号}', detail: '时序波形' },
  { label: 'binary', insert: 'binary ${1:信号}', detail: '二进制波形' },
];

type MermaidType = 'flowchart' | 'sequence' | 'class' | 'state' | 'er' | 'journey' | 'gantt' | 'pie'
  | 'quadrant' | 'requirement' | 'gitGraph' | 'mindmap' | 'timeline' | 'zenuml' | 'sankey'
  | 'xychart' | 'block' | 'packet' | 'kanban' | 'architecture' | 'radar' | 'c4';

type PlantumlType = 'sequence' | 'activity' | 'class' | 'usecase' | 'component' | 'state' | 'object'
  | 'mindmap' | 'wbs' | 'salt' | 'json' | 'yaml' | 'gantt' | 'chen' | 'ditaa' | 'timing' | 'common';

function mermaidType(source: string): MermaidType | 'unknown' {
  const first = source.split(/\r?\n/).map(line => line.trim()).find(line => line && !line.startsWith('%%'));
  if (!first) return 'unknown';
  const token = first.split(/\s+/)[0];
  if (token === 'graph' || token === 'flowchart') return 'flowchart';
  if (token === 'sequenceDiagram') return 'sequence';
  if (token === 'classDiagram' || token === 'classDiagram-v2') return 'class';
  if (token === 'stateDiagram' || token === 'stateDiagram-v2') return 'state';
  if (token === 'erDiagram') return 'er';
  if (token === 'journey') return 'journey';
  if (token === 'gantt') return 'gantt';
  if (token === 'pie') return 'pie';
  if (token === 'quadrantChart') return 'quadrant';
  if (token === 'requirementDiagram') return 'requirement';
  if (token === 'gitGraph') return 'gitGraph';
  if (token === 'mindmap') return 'mindmap';
  if (token === 'timeline') return 'timeline';
  if (token === 'zenuml') return 'zenuml';
  if (token === 'sankey-beta') return 'sankey';
  if (token === 'xychart-beta') return 'xychart';
  if (token === 'block-beta') return 'block';
  if (token === 'packet-beta') return 'packet';
  if (token === 'kanban') return 'kanban';
  if (token === 'architecture-beta') return 'architecture';
  if (token === 'radar-beta') return 'radar';
  if (/^C4(?:Context|Container|Component|Dynamic|Deployment)$/.test(token)) return 'c4';
  return 'unknown';
}

function plantumlType(source: string): PlantumlType | 'unknown' {
  const trimmed = source.trim();
  if (!trimmed) return 'unknown';
  if (/^@startmindmap\b/m.test(trimmed)) return 'mindmap';
  if (/^@startwbs\b/m.test(trimmed)) return 'wbs';
  if (/^@startsalt\b/m.test(trimmed)) return 'salt';
  if (/^@startjson\b/m.test(trimmed)) return 'json';
  if (/^@startyaml\b/m.test(trimmed)) return 'yaml';
  if (/^@startgantt\b/m.test(trimmed)) return 'gantt';
  if (/^@startchen\b/m.test(trimmed)) return 'chen';
  if (/^@startditaa\b/m.test(trimmed)) return 'ditaa';
  if (!/^@startuml\b/m.test(trimmed)) return 'unknown';
  if (/^\s*(?:participant|actor|boundary|control|entity|database|collections|queue)\b/m.test(trimmed)) return 'sequence';
  if (/^\s*(?:start|stop|if\s*\(|while\s*\(|repeat|fork|split|partition|swimlane)\b/m.test(trimmed)) return 'activity';
  if (/^\s*(?:class|abstract\s+class|interface|enum|annotation|struct)\b/m.test(trimmed)) return 'class';
  if (/^\s*state\b/m.test(trimmed)) return 'state';
  if (/^\s*usecase\b/m.test(trimmed)) return 'usecase';
  if (/^\s*(?:object|map)\b/m.test(trimmed)) return 'object';
  if (/^\s*(?:component|node|cloud|folder|frame|artifact|card|rectangle|circle|person|database|queue|collections|stack|storage|agent)\b/m.test(trimmed)) return 'component';
  if (/(?:->>|-->>|->|-->|--x|-x)/.test(trimmed)) return 'sequence';
  if (/(?:robust|concise|binary)\s+\w+/.test(trimmed)) return 'timing';
  return 'common';
}

const MERMAID_HEADER_LABELS = new Set([
  'graph TD', 'graph TB', 'graph LR', 'graph RL', 'graph BT',
  'flowchart TD', 'flowchart TB', 'flowchart LR', 'flowchart RL', 'flowchart BT',
  'sequenceDiagram', 'classDiagram', 'stateDiagram-v2', 'erDiagram', 'journey', 'gantt',
  'pie', 'quadrantChart', 'requirementDiagram', 'gitGraph', 'mindmap', 'timeline', 'zenuml',
  'sankey-beta', 'xychart-beta', 'block-beta', 'packet-beta', 'kanban', 'architecture-beta',
  'radar-beta', 'C4Context', 'C4Container', 'C4Component',
]);

const MERMAID_TYPES: Record<string, MermaidType[]> = {
  subgraph: ['flowchart'], end: ['flowchart', 'block'], 'direction LR': ['flowchart', 'state'],
  'direction TB': ['flowchart', 'state'], classDef: ['flowchart', 'class', 'state', 'quadrant'],
  class: ['flowchart', 'class', 'state'], style: ['flowchart', 'class', 'state'], linkStyle: ['flowchart', 'class'],
  click: ['flowchart'],
  participant: ['sequence'], actor: ['sequence'], boundary: ['sequence'], control: ['sequence'],
  entity: ['sequence'], database: ['sequence'], collections: ['sequence'], queue: ['sequence'],
  autonumber: ['sequence'], activate: ['sequence'], deactivate: ['sequence'], loop: ['sequence'],
  alt: ['sequence'], opt: ['sequence'], par: ['sequence'], critical: ['sequence'], break: ['sequence'],
  rect: ['sequence'], note: ['sequence', 'state'], 'note over': ['sequence'], box: ['sequence'],
  namespace: ['class'], state: ['state'], '<<interface>>': ['class'], '<<abstract>>': ['class'],
  '<<enumeration>>': ['class'], relationship: ['er'], PK: ['er'], FK: ['er'],
  title: ['gantt', 'journey', 'pie', 'quadrant', 'timeline', 'xychart', 'kanban'],
  section: ['gantt', 'journey', 'timeline'], task: ['gantt', 'journey'], milestone: ['gantt'],
  dateFormat: ['gantt'], axisFormat: ['gantt'], commit: ['gitGraph'], branch: ['gitGraph'],
  checkout: ['gitGraph'], merge: ['gitGraph'], tag: ['gitGraph'], 'cherry-pick': ['gitGraph'],
  reset: ['gitGraph'], root: ['mindmap'], period: ['timeline'], 'x-axis': ['quadrant', 'xychart'],
  'y-axis': ['quadrant', 'xychart'], point: ['quadrant'], showData: ['pie'],
  requirement: ['requirement'], element: ['requirement'],
  Person: ['c4'], System: ['c4'], Container: ['c4'], Component: ['c4'], Rel: ['c4'],
  '-->': ['flowchart', 'sequence', 'class', 'state'], '---': ['flowchart'],
  '-.->': ['flowchart'], '==>': ['flowchart'], '-->|label|': ['flowchart'],
  '-->>': ['sequence'], '->>': ['sequence'], '--x': ['flowchart', 'sequence'], '--o': ['flowchart'],
  '--|>': ['class'], '*--': ['class'], 'o--': ['class'], '..>': ['class', 'er'],
  bar: ['xychart'], line: ['xychart'], columns: ['block'], block: ['block'], space: ['block'],
  group: ['architecture'], service: ['architecture'], junction: ['architecture'], in: ['architecture'],
  todo: ['kanban'], doing: ['kanban'], done: ['kanban'],
};

const PLANTUML_HEADER_LABELS = new Set([
  '@startuml', '@enduml', '@startmindmap', '@endmindmap', '@startwbs', '@endwbs',
  '@startsalt', '@endsalt', '@startjson', '@endjson', '@startyaml', '@endyaml',
  '@startgantt', '@endgantt', '@startchen', '@endchen', '@startditaa', '@endditaa',
]);

const PLANTUML_TYPES: Record<string, PlantumlType[]> = {
  participant: ['sequence'], actor: ['sequence', 'usecase'], boundary: ['sequence'],
  control: ['sequence'], entity: ['sequence'], database: ['sequence', 'component'],
  collections: ['sequence', 'component'], queue: ['sequence', 'component'], as: ['sequence', 'usecase'],
  autonumber: ['sequence'], activate: ['sequence'], deactivate: ['sequence'], create: ['sequence'],
  destroy: ['sequence'], return: ['sequence'], box: ['sequence'], alt: ['sequence'], opt: ['sequence'],
  loop: ['sequence'], par: ['sequence'], break: ['sequence'], critical: ['sequence'], group: ['sequence'],
  'note left': ['sequence', 'activity', 'state', 'class', 'usecase', 'component'],
  'note right': ['sequence', 'activity', 'state', 'class', 'usecase', 'component'],
  'note over': ['sequence', 'activity', 'state', 'class', 'usecase', 'component'],
  'ref over': ['sequence'],
  start: ['activity'], stop: ['activity'], if: ['activity'], elseif: ['activity'], else: ['activity'],
  endif: ['activity'], while: ['activity'], repeat: ['activity'], fork: ['activity', 'state'],
  split: ['activity'], partition: ['activity'], swimlane: ['activity'], detach: ['activity'],
  class: ['class'], abstract: ['class'], interface: ['class', 'component'], enum: ['class'],
  annotation: ['class'], struct: ['class'], 'entity {}': ['class'], package: ['class', 'usecase', 'component'],
  'hide empty members': ['class'], 'hide circle': ['class'], 'show stereotype': ['class'],
  usecase: ['usecase', 'component'], rectangle: ['usecase', 'component'], person: ['component'],
  component: ['component'], node: ['component'], cloud: ['component'], folder: ['component'],
  frame: ['component'], artifact: ['component'], card: ['component'], circle: ['component'],
  stack: ['component'], storage: ['component'], agent: ['component'], together: ['component'],
  state: ['state'], join: ['state'], object: ['object'], map: ['object'], json: ['object'],
  'left side': ['mindmap', 'wbs'], 'right side': ['mindmap', 'wbs'],
  'Project starts': ['gantt'], '[task]': ['gantt'], robust: ['timing'], concise: ['timing'], binary: ['timing'],
};

export function allCompletions(language: DiagramLanguage): readonly DiagramCompletion[] {
  return language === 'mermaid' ? MERMAID_COMPLETIONS : PLANTUML_COMPLETIONS;
}

export function completionsFor(language: DiagramLanguage, prefix: string, source = ''): DiagramCompletion[] {
  let list = [...allCompletions(language)];
  if (language === 'mermaid') {
    const type = mermaidType(source);
    if (type !== 'unknown') {
      list = list.filter(item => {
        if (MERMAID_HEADER_LABELS.has(item.label)) return false;
        const allowed = MERMAID_TYPES[item.label];
        return !allowed || allowed.includes(type);
      });
      if (type === 'sequence') list = [...SEQUENCE_ARROWS, ...list];
    }
  } else {
    const type = plantumlType(source);
    if (type !== 'unknown') {
      list = list.filter(item => {
        if (PLANTUML_HEADER_LABELS.has(item.label)) return false;
        // `@startuml` alone does not tell us which diagram family it is; keep
        // all keywords available until the body reveals the family.
        if (type === 'common') return true;
        const allowed = PLANTUML_TYPES[item.label];
        return !allowed || allowed.includes(type);
      });
    }
  }
  const seen = new Set<string>();
  list = list.filter(item => {
    const key = item.label.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const needle = prefix.toLowerCase();
  if (!needle) return list.slice(0, 12);
  return list.filter(item => item.label.toLowerCase().startsWith(needle)).slice(0, 12);
}
