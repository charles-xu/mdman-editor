-- scripts/normalize.lua —— pandoc 过滤器（docx -> Markdown）
--   1) 给标题补层级编号（1 / 1.1 / 1.1.1），复刻 Word 的多级自动编号；
--      已手打编号的标题（如 "4.7 标题"）不叠加，但会推进计数器
--      由环境变量 MD_NUMBERING 控制：0 = 不加（Word 里编号是手打进去的，或用户显式关闭）
--   2) 图片去掉宽高属性，让 writer 输出 ![]() 而不是 <img> 标签
--   3) 解包 Word 段落样式 Div（保留内容）；空 Div 丢弃
--   4) 修订（--track-changes=all）：插入保留为正文，删除转删线；嵌套删除压平成一层
--   5) 批注：Word 批注转成 Markdown 脚注（作者、日期、正文放进文末定义），不再静默丢弃
local counters = { 0, 0, 0, 0, 0, 0 }
local enabled = (os.getenv("MD_NUMBERING") or "1") ~= "0"

-- 标题里手打的章节号（"4.7 标题" / "5.3.1标题" / "5 标题"），没有则返回 nil。
-- 带点的编号（5.3.1约束条件）中文文档经常不留空格，也要认；
-- 纯整数必须后跟空白/行尾，避免把 "2026年度规划" 当成章节号。
local function manual_number(text)
  local m = text:match('^(%d+%.%d+[%d%.]*)')
    or text:match('^(%d+)%.[%s\u{3000}]')
    or text:match('^(%d+)[%s\u{3000}]')
    or text:match('^(%d+)$')
  if not m then return nil end
  return (m:gsub('%.$', ''))
end

-- 手打编号要推进计数器：整篇既有手打编号又有靠 Word 自动编号的标题时
-- （中文规范常见：章标题手打 "5 架构设计"，下面子标题没写数字），
-- 只跳过叠加而不推进计数，会把后面的自动标题全编成 "0.1 / 0.2 …"。
local function advance_from_manual(num, level)
  local parts = {}
  for piece in tostring(num):gmatch('%d+') do parts[#parts + 1] = tonumber(piece) end
  -- 编号段数和标题层级对不上（如 H1 上写着 "4.7 标题"）：它不是本层级的 Word 编号，
  -- 不拿它推进计数，反而清掉本层及以下，避免后续无编号标题错编成 5.x。
  if #parts > level then
    for i = level, #counters do counters[i] = 0 end
    return
  end
  for i = 1, math.min(#parts, #counters) do
    if i <= level then counters[i] = parts[i] end
  end
  for i = level + 1, #counters do counters[i] = 0 end
end

function Header(h)
  if not enabled or h.level > #counters then return h end
  local text = pandoc.utils.stringify(h.content)
  local manual = manual_number(text)
  if manual then
    -- 标题文本里已经写死章节号（如 "4.7 Supplier-chain accountability"）：不叠加，但要推进计数
    advance_from_manual(manual, h.level)
    return h
  end
  counters[h.level] = counters[h.level] + 1
  for i = h.level + 1, #counters do counters[i] = 0 end
  local parts = {}
  for i = 1, h.level do parts[#parts + 1] = tostring(counters[i]) end
  h.content:insert(1, pandoc.Space())
  h.content:insert(1, pandoc.Str(table.concat(parts, ".")))
  return h
end

function Image(img)
  img.attributes = {}
  return img
end

-- Word 下划线在 GFM 里没有原生语法（pandoc 只能写原始 HTML `<u>…</u>`），
-- Word 下划线在 GFM 里没有原生语法（pandoc 只能写原始 HTML `<u>…</u>`）。整段被
-- 下划线标出的排版内容会让正文混进成对标签、干扰阅读与源码审阅；下划线只当排版、
-- 不导入，文字原样保留（编辑器里用户自己 Ctrl+U 加的下划线照旧是 `<u>…</u>`）。
function Underline(el)
  return el.content
end

function Div(d)
  if #d.content == 0 then return {} end
  -- Word 段落样式只是排版壳：解包成里面的块。否则列表项里的 Div 会写成
  -- `- <div ...>`，postprocess 去掉标签后留下 4 空格缩进，被当成代码块。
  return d.content
end

-- 删除线里嵌套的删除线（多位作者修订叠加）压平成一层：否则 writer 输出
-- `~~~~文本~~`，CommonMark 把四连波浪线当字面量，整段删除线丢失。
-- 顺带把删除线里的 Note（批注锚点）摘出来：脚注引用被包在删除线里时
-- （`~~post-[^3]SOP~~`），~~ 与 [^n] 的解析会互相干扰；调用方把 Note 挪到删除线之后。
-- 返回 kept（不含 Strikeout 与 Note）和 notes（按出现顺序）。
local function split_strike(inlines)
  local kept = {}
  local notes = {}
  local function walk(items)
    for _, el in ipairs(items) do
      if el.t == 'Strikeout' then
        walk(el.content)
      elseif el.t == 'Note' then
        notes[#notes + 1] = el
      else
        kept[#kept + 1] = el
      end
    end
  end
  walk(inlines)
  return kept, notes
end

local function trim(s)
  return (s:gsub('^%s+', ''):gsub('%s+$', ''))
end

-- Word 批注（comment-start span）→ 脚注：正文保留在锚点位置作为 [^n]，
-- 作者/日期/批注文字进文末脚注定义。
local function comment_note(el)
  local author = el.attributes['author'] or ''
  -- Word 批注作者名后面常带编号后缀（"张三 [3]"），是批注人列表序号，
  -- 不是名字的一部分；保留只会让读者困惑。
  author = author:gsub('%s*%[%d+%]%s*$', ''):gsub('%s*【%d+】%s*$', '')
  local date = el.attributes['date'] or ''
  local text = trim(pandoc.utils.stringify(el.content))
  if text == '' then return nil end
  local stamp = ''
  if author ~= '' and date ~= '' then
    stamp = author .. '（' .. date:sub(1, 10) .. '）'
  elseif author ~= '' then
    stamp = author
  elseif date ~= '' then
    stamp = date:sub(1, 10)
  end
  local prefix = stamp ~= '' and ('批注 · ' .. stamp .. '：') or '批注：'
  return pandoc.Note({ pandoc.Para({ pandoc.Str(prefix .. text) }) })
end

function Span(el)
  local classes = el.classes
  if classes:includes('comment-start') then
    return comment_note(el) or {}
  end
  if classes:includes('comment-end') then
    return {}
  end
  if classes:includes('paragraph-insertion') or classes:includes('paragraph-deletion') then
    return {}
  end
  if classes:includes('deletion') then
    local kept, notes = split_strike(el.content)
    local out = pandoc.Inlines({})
    if #kept > 0 then out:insert(pandoc.Strikeout(pandoc.Inlines(kept))) end
    for _, note in ipairs(notes) do out:insert(note) end
    if #out == 0 then return {} end
    return out
  end
  if classes:includes('insertion') or classes:includes('mark') then
    return el.content
  end
end
