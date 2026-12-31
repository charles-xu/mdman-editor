/** Detect list-label markers and horizontal rules from PDF drawing operators. */
function multiply(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function transformPoint(ctm, x, y) {
  return [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
}

function pathBounds(pathOps, coords, ctm) {
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const points = [];
  if (Array.isArray(pathOps) && pathOps.length === 1 && pathOps[0] === 19 && coords.length >= 4) {
    const [x, y, w, h] = coords;
    points.push([x, y], [x + w, y], [x, y + h], [x + w, y + h]);
  } else if (Array.isArray(coords[0])) {
    for (const point of coords) {
      if (Array.isArray(point) && point.length >= 2) points.push([point[0], point[1]]);
    }
  } else {
    for (let i = 0; i + 1 < coords.length; i += 2) points.push([coords[i], coords[i + 1]]);
  }
  if (points.length === 0) return null;
  const transformed = points.map(([x, y]) => transformPoint(ctm, x, y));
  const xs = transformed.map(point => point[0]);
  const ys = transformed.map(point => point[1]);
  return {
    x0: Math.min(...xs),
    x1: Math.max(...xs),
    y0: Math.min(...ys),
    y1: Math.max(...ys),
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
  };
}

function walkPage(opList, pdfjs, visit) {
  if (!opList) return;
  const ops = pdfjs.OPS;
  const stack = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  let inLabel = false;
  for (let i = 0; i < opList.fnArray.length; i += 1) {
    const fn = opList.fnArray[i];
    const args = opList.argsArray[i];
    if (fn === ops.save) {
      stack.push(ctm);
      continue;
    }
    if (fn === ops.restore) {
      ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      continue;
    }
    if (fn === ops.transform && Array.isArray(args) && args.length >= 6) {
      ctm = multiply(ctm, args);
      continue;
    }
    if (fn === ops.beginMarkedContentProps || fn === ops.beginMarkedContent) {
      if (args?.[0] === 'Lbl') inLabel = true;
      continue;
    }
    if (fn === ops.endMarkedContent) {
      inLabel = false;
      continue;
    }
    if (fn === ops.constructPath) {
      const bounds = pathBounds(args?.[0], args?.[1], ctm);
      if (!bounds) continue;
      const next = opList.fnArray[i + 1];
      visit({ bounds, inLabel, filled: next === ops.fill || next === ops.eoFill });
    }
  }
}

export function extractListMarkers(opList, pdfjs) {
  const markers = [];
  walkPage(opList, pdfjs, ({ bounds, inLabel }) => {
    if (!inLabel) return;
    const x = (bounds.x0 + bounds.x1) / 2;
    const y = (bounds.y0 + bounds.y1) / 2;
    if (bounds.width > 24 || bounds.height > 24) return;
    markers.push({ x, y });
  });
  const centers = [];
  for (const marker of [...markers].sort((a, b) => a.x - b.x)) {
    let center = centers.find(item => Math.abs(item.x - marker.x) <= 5);
    if (!center) {
      center = { x: marker.x, level: centers.length };
      centers.push(center);
    }
    marker.level = center.level;
  }
  return markers;
}

export function extractHorizontalRules(opList, pdfjs, pageWidth) {
  const rules = [];
  walkPage(opList, pdfjs, ({ bounds, filled }) => {
    if (!filled) return;
    if (bounds.width < Math.max(120, pageWidth * 0.35)) return;
    if (bounds.height > 4) return;
    const y = (bounds.y0 + bounds.y1) / 2;
    if (!rules.some(rule => Math.abs(rule.y - y) <= 2)) {
      rules.push({ y, x0: bounds.x0, x1: bounds.x1, width: bounds.width });
    }
  });
  return rules.sort((a, b) => b.y - a.y);
}

/** Collect text runs drawn with fill+stroke (fake bold) from PDF operators. */
export function extractPaintedBoldRuns(opList, pdfjs) {
  if (!opList) return [];
  const ops = pdfjs.OPS;
  const runs = [];
  let mode = 0;
  const modes = [];
  for (let i = 0; i < opList.fnArray.length; i += 1) {
    const fn = opList.fnArray[i];
    const args = opList.argsArray[i];
    if (fn === ops.save) {
      modes.push(mode);
      continue;
    }
    if (fn === ops.restore) {
      mode = modes.pop() ?? 0;
      continue;
    }
    if (fn === ops.setTextRenderingMode) {
      mode = Number(args?.[0]) || 0;
      continue;
    }
    if (fn !== ops.showText) continue;
    const glyphs = Array.isArray(args?.[0]) ? args[0] : [];
    const text = glyphs.map(glyph => glyph?.unicode ?? '').join('');
    if (!text) continue;
    const bold = mode === 2 || mode === 6;
    const last = runs[runs.length - 1];
    if (last && last.bold === bold) last.text += text;
    else runs.push({ text, bold });
  }
  return runs;
}

/** Mark text items whose glyphs were mostly drawn with painted bold. */
export function markPaintedBold(items, runs) {
  if (!runs.length) return;
  let runIndex = 0;
  let runOffset = 0;
  const normalizeChar = ch => ch.normalize('NFKC');
  const nextChar = () => {
    while (runIndex < runs.length) {
      const run = runs[runIndex];
      while (runOffset < run.text.length) {
        const ch = run.text[runOffset];
        runOffset += 1;
        if (!/\s/.test(ch)) return { ch: normalizeChar(ch), bold: run.bold };
      }
      runIndex += 1;
      runOffset = 0;
    }
    return null;
  };
  for (const item of items) {
    const chars = [...String(item.str ?? '')].filter(ch => !/\s/.test(ch)).map(normalizeChar);
    if (chars.length === 0) continue;
    let boldCount = 0;
    for (const ch of chars) {
      let current = nextChar();
      let guard = 0;
      while (current && current.ch !== ch && guard < 100) {
        current = nextChar();
        guard += 1;
      }
      if (current?.bold) boldCount += 1;
    }
    if (boldCount >= chars.length * 0.6) item.bold = true;
  }
}
