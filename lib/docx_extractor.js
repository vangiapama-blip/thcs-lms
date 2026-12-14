'use strict';

const zlib = require('zlib');
const aiAnswerDetector = require('../ai_answer_detector.js');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword',
  '.pdf': 'application/pdf',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.mp4': 'video/mp4',
  '.avi': 'video/x-msvideo',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.zip': 'application/zip',
  '.rar': 'application/x-rar-compressed'
};

const COMPRESSIBLE_TYPES = new Set([
  'text/html; charset=utf-8',
  'text/css; charset=utf-8',
  'application/javascript; charset=utf-8',
  'application/json; charset=utf-8',
  'image/svg+xml'
]);

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&#(\d+);/g, (_, d) => {
      const code = parseInt(d, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => {
      const code = parseInt(h, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function readZipEntriesMap(zipBuf, wantedLowerNamesSet) {
  if (!Buffer.isBuffer(zipBuf) || zipBuf.length < 22) return null;
  const searchStart = Math.max(0, zipBuf.length - 65560);
  let eocdOffset = -1;
  for (let i = zipBuf.length - 22; i >= searchStart; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) return null;

  const names = [];
  const entries = {};
  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  let ptr = cdOffset;
  for (let i = 0; i < totalEntries && ptr + 46 <= zipBuf.length; i++) {
    if (zipBuf.readUInt32LE(ptr) !== 0x02014b50) break;
    const method = zipBuf.readUInt16LE(ptr + 10);
    const compSize = zipBuf.readUInt32LE(ptr + 20);
    const nameLen = zipBuf.readUInt16LE(ptr + 28);
    const extraLen = zipBuf.readUInt16LE(ptr + 30);
    const commentLen = zipBuf.readUInt16LE(ptr + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(ptr + 42);
    const entryName = zipBuf.toString('utf8', ptr + 46, ptr + 46 + nameLen).replace(/\\/g, '/');
    names.push(entryName);

    const lower = entryName.toLowerCase();
    if (wantedLowerNamesSet.has(lower) && localHeaderOffset + 30 <= zipBuf.length && zipBuf.readUInt32LE(localHeaderOffset) === 0x04034b50) {
      const lhNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
      const lhExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
      if (dataStart + compSize <= zipBuf.length) {
        const compressedSlice = zipBuf.subarray(dataStart, dataStart + compSize);
        if (method === 0) entries[lower] = compressedSlice;
        else if (method === 8) entries[lower] = zlib.inflateRawSync(compressedSlice);
      }
    }
    ptr += 46 + nameLen + extraLen + commentLen;
  }
  return { names, entries };
}

function toRomanNumeral(num) {
  const n = Math.max(1, Math.min(3999, parseInt(num, 10) || 1));
  const table = [
    [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'],
    [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'],
    [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']
  ];
  let rem = n, out = '';
  for (const [val, sym] of table) {
    while (rem >= val) { out += sym; rem -= val; }
  }
  return out;
}

function formatDocxListValue(val, numFmt) {
  const n = parseInt(val, 10) || 1;
  switch (numFmt) {
    case 'upperLetter': return String.fromCharCode(65 + ((n - 1) % 26));
    case 'lowerLetter': return String.fromCharCode(97 + ((n - 1) % 26));
    case 'upperRoman': return toRomanNumeral(n);
    case 'lowerRoman': return toRomanNumeral(n).toLowerCase();
    case 'decimal':
    default: return String(n);
  }
}

function parseDocxLvlXml(lvlXml, defaultIlvl = '0') {
  const ilvlM = lvlXml.match(/<w:lvl\b[^>]*w:ilvl=["'](\d+)["']/i);
  const ilvl = ilvlM ? ilvlM[1] : String(defaultIlvl);
  const startM = lvlXml.match(/<w:start\b[^>]*w:val=["'](\d+)["']/i);
  const fmtM = lvlXml.match(/<w:numFmt\b[^>]*w:val=["']([^"']+)["']/i);
  const txtM = lvlXml.match(/<w:lvlText\b[^>]*w:val=["']([^"']*)["']/i);
  return {
    ilvl,
    def: {
      start: startM ? parseInt(startM[1], 10) : 1,
      numFmt: fmtM ? fmtM[1] : 'decimal',
      lvlText: txtM ? decodeXmlEntities(txtM[1]) : `%${parseInt(ilvl, 10) + 1}.`
    }
  };
}

function parseDocxStylesXml(stylesXmlStr) {
  const rawStyles = {};
  if (!stylesXmlStr) return {};

  const styleMatches = stylesXmlStr.match(/<w:style\b[\s\S]*?<\/w:style>/gi) || [];
  for (const sXml of styleMatches) {
    const idM = sXml.match(/<w:style\b[^>]*w:styleId=["']([^"']+)["']/i);
    if (!idM) continue;
    const basedOnM = sXml.match(/<w:basedOn\b[^>]*w:val=["']([^"']+)["']/i);
    const numPrM = sXml.match(/<w:numPr\b[^>]*>([\s\S]*?)<\/w:numPr>/i);
    let numId = null;
    let ilvl = null;
    if (numPrM) {
      const nidM = numPrM[1].match(/<w:numId\b[^>]*w:val=["']([^"']+)["']/i);
      const ilvM = numPrM[1].match(/<w:ilvl\b[^>]*w:val=["'](\d+)["']/i);
      if (nidM) numId = nidM[1];
      if (ilvM) ilvl = ilvM[1];
    }
    rawStyles[idM[1]] = { basedOn: basedOnM ? basedOnM[1] : null, numId, ilvl };
  }

  const resolvedMap = {};
  const resolveStyle = (sid, depth = 0) => {
    if (!sid || depth > 10) return null;
    if (resolvedMap[sid] !== undefined) return resolvedMap[sid];
    const entry = rawStyles[sid];
    if (!entry) {
      resolvedMap[sid] = null;
      return null;
    }
    const parent = entry.basedOn ? resolveStyle(entry.basedOn, depth + 1) : null;
    const numId = entry.numId !== null ? entry.numId : (parent ? parent.numId : null);
    const ilvl = entry.ilvl !== null ? entry.ilvl : (parent ? parent.ilvl : '0');
    const out = numId ? { numId, ilvl: ilvl || '0' } : null;
    resolvedMap[sid] = out;
    return out;
  };
  for (const sid of Object.keys(rawStyles)) resolveStyle(sid);
  return resolvedMap;
}

function parseDocxNumberingXml(numberingXmlStr) {
  const abstractMap = {};
  const numMap = {};
  if (!numberingXmlStr) return { abstractMap, numMap };

  const absMatches = numberingXmlStr.match(/<w:abstractNum\b[\s\S]*?<\/w:abstractNum>/gi) || [];
  for (const absXml of absMatches) {
    const idM = absXml.match(/<w:abstractNum\b[^>]*w:abstractNumId=["']([^"']+)["']/i);
    if (!idM) continue;
    const lvls = {};
    const lvlMatches = absXml.match(/<w:lvl\b[\s\S]*?<\/w:lvl>/gi) || [];
    for (const lvlXml of lvlMatches) {
      const parsed = parseDocxLvlXml(lvlXml, '0');
      lvls[parsed.ilvl] = parsed.def;
    }
    abstractMap[idM[1]] = lvls;
  }

  const numMatches = numberingXmlStr.match(/<w:num\b[\s\S]*?<\/w:num>/gi) || [];
  for (const nXml of numMatches) {
    const nidM = nXml.match(/<w:num\b[^>]*w:numId=["']([^"']+)["']/i);
    const aidM = nXml.match(/<w:abstractNumId\b[^>]*w:val=["']([^"']+)["']/i);
    if (!nidM || !aidM) continue;
    const overrides = {};
    const lvlOverrides = {};
    const ovMatches = nXml.match(/<w:lvlOverride\b[\s\S]*?<\/w:lvlOverride>/gi) || [];
    for (const ovXml of ovMatches) {
      const ilvlM = ovXml.match(/<w:lvlOverride\b[^>]*w:ilvl=["'](\d+)["']/i);
      if (!ilvlM) continue;
      const stM = ovXml.match(/<w:startOverride\b[^>]*w:val=["'](\d+)["']/i);
      if (stM) overrides[ilvlM[1]] = parseInt(stM[1], 10);
      const ovLvlM = ovXml.match(/<w:lvl\b[\s\S]*?<\/w:lvl>/i);
      if (ovLvlM) lvlOverrides[ilvlM[1]] = parseDocxLvlXml(ovLvlM[0], ilvlM[1]).def;
    }
    numMap[nidM[1]] = { abstractNumId: aidM[1], overrides, lvlOverrides };
  }
  return { abstractMap, numMap };
}

function renderDocxDocumentXml(docXmlStr, numberingXmlStr, stylesXmlStr = '') {
  const { abstractMap, numMap } = parseDocxNumberingXml(numberingXmlStr);
  const styleNumMap = parseDocxStylesXml(stylesXmlStr);
  const counters = {};

  const nextPrefixForNumPr = (numId, ilvl) => {
    if (!numId || numId === '0') return '';
    const numDef = numMap[numId];
    if (!numDef) return '';
    const abs = abstractMap[numDef.abstractNumId] || {};
    const ilvlKey = String(ilvl || '0');
    const lvlDef = (numDef.lvlOverrides && numDef.lvlOverrides[ilvlKey]) || abs[ilvlKey];
    if (!lvlDef || lvlDef.numFmt === 'bullet' || lvlDef.numFmt === 'none') return '';

    if (!counters[numId]) counters[numId] = {};
    const lvlNum = parseInt(ilvlKey, 10) || 0;
    const startVal = (numDef.overrides[ilvlKey] !== undefined) ? numDef.overrides[ilvlKey] : lvlDef.start;
    counters[numId][lvlNum] = (counters[numId][lvlNum] === undefined) ? startVal : (counters[numId][lvlNum] + 1);
    for (let k = lvlNum + 1; k < 9; k++) delete counters[numId][k];

    const tpl = lvlDef.lvlText || `%${lvlNum + 1}.`;
    return tpl.replace(/%([1-9])/g, (_, d) => {
      const targetLvl = parseInt(d, 10) - 1;
      const tKey = String(targetLvl);
      const targetDef = (numDef.lvlOverrides && numDef.lvlOverrides[tKey]) || abs[tKey];
      const curVal = counters[numId][targetLvl] !== undefined ? counters[numId][targetLvl] : (targetDef ? targetDef.start : 1);
      return formatDocxListValue(curVal, targetDef ? targetDef.numFmt : 'decimal');
    }).trim();
  };

  const styleFmtMap = aiAnswerDetector.parseDocxStylesFmtMap ? aiAnswerDetector.parseDocxStylesFmtMap(stylesXmlStr) : {};
  const plainFmt = () => ({ b: false, i: false, u: false, hi: false, color: '' });
  const parseFmt = (rPrXml, baseFmt) => aiAnswerDetector.parseDocxRunFmt(rPrXml, baseFmt);
  const mergeFmt = (a, b) => aiAnswerDetector.mergeDocxRunFmts(a, b);
  const outLines = [];
  const scopeStack = [];
  const skipStack = [];
  const skipTagsRe = /^<(w:instrText|w:delText|w:fldData|mc:Fallback|w:pPrChange|w:rPrChange)\b(?![^>]*\/>)/i;
  const skipCloseRe = /^<\/(w:instrText|w:delText|w:fldData|mc:Fallback|w:pPrChange|w:rPrChange)>/i;
  let dsTableCols = null;

  const pushLineEntry = (entry) => {
    if (!entry) return;
    if (scopeStack.length > 0) {
      const parent = scopeStack[scopeStack.length - 1];
      if (parent.kind === 'tc') {
        parent.lines.push(entry);
        return;
      }
    }
    outLines.push(entry);
  };

  const pushChunk = (rawText, customFmt) => {
    if (!rawText) return;
    if (scopeStack.length > 0) {
      const top = scopeStack[scopeStack.length - 1];
      if (top.kind === 'p') {
        if (top.pPrDepth === 0 && top.rPrDepth === 0) {
          const decoded = decodeXmlEntities(rawText);
          if (decoded) top.chunks.push({ text: decoded, fmt: customFmt || { ...top.curRunFmt } });
        }
        return;
      } else if (top.kind === 'tc') {
        if (top.tcPrDepth > 0 || !/\S/.test(rawText)) return;
        const decoded = decodeXmlEntities(rawText);
        if (decoded) top.lines.push({ text: decoded, chunks: [{ text: decoded, fmt: customFmt || plainFmt() }] });
        return;
      }
    }
    if (!/\S/.test(rawText)) return;
    const decoded = decodeXmlEntities(rawText);
    if (decoded) outLines.push({ text: decoded, chunks: [{ text: decoded, fmt: customFmt || plainFmt() }] });
  };

  const tokRe = /<[^>]+>|[^<]+/g;
  let m;
  while ((m = tokRe.exec(docXmlStr)) !== null) {
    const tok = m[0];
    if (!tok.startsWith('<')) {
      if (skipStack.length === 0) {
        if (scopeStack.length > 0) {
          const top = scopeStack[scopeStack.length - 1];
          if (top.kind === 'p') {
            if (top.pPrDepth === 0 && top.rPrDepth === 0) pushChunk(tok);
          } else if (top.kind === 'tc') {
            if (top.tcPrDepth === 0 && /\S/.test(tok)) pushChunk(tok);
          }
        } else {
          if (/\S/.test(tok)) pushChunk(tok);
        }
      }
      continue;
    }

    const openSkipM = tok.match(skipTagsRe);
    if (openSkipM) {
      skipStack.push(openSkipM[1].toLowerCase());
      continue;
    }
    const closeSkipM = tok.match(skipCloseRe);
    if (closeSkipM) {
      const targetTag = closeSkipM[1].toLowerCase();
      for (let si = skipStack.length - 1; si >= 0; si--) {
        if (skipStack[si] === targetTag) {
          skipStack.splice(si, skipStack.length - si);
          break;
        }
      }
      continue;
    }
    if (skipStack.length > 0) continue;

    if (/^<w:tbl\b(?![^>]*\/>)/i.test(tok)) {
      dsTableCols = null;
      continue;
    }
    if (/^<\/w:tbl>/i.test(tok)) {
      dsTableCols = null;
      continue;
    }

    if (/^<w:tr\b(?![^>]*\/>)/i.test(tok)) {
      scopeStack.push({ kind: 'tr', cells: [] });
      continue;
    }
    if (/^<\/w:tr>/i.test(tok)) {
      const trIdx = (() => {
        for (let i = scopeStack.length - 1; i >= 0; i--) if (scopeStack[i].kind === 'tr') return i;
        return -1;
      })();
      if (trIdx !== -1) {
        const finishedTr = scopeStack.splice(trIdx, scopeStack.length - trIdx)[0];
        const rawCells = finishedTr.cells || [];
        const cellTexts = rawCells.map(c => c.lines.map(l => l.text).join('\n').trim());
        if (cellTexts.length >= 3) {
          const cLast = (cellTexts[cellTexts.length - 1] || '').toLowerCase();
          const cPrev = (cellTexts[cellTexts.length - 2] || '').toLowerCase();
          if (/^(?:đúng|đ|true)$/i.test(cPrev) && /^(?:sai|s|false)$/i.test(cLast)) {
            dsTableCols = { len: cellTexts.length, dungIdx: cellTexts.length - 2, saiIdx: cellTexts.length - 1 };
          } else if (dsTableCols && rawCells.length === dsTableCols.len) {
            const dv = cellTexts[dsTableCols.dungIdx];
            const sv = cellTexts[dsTableCols.saiIdx];
            const markRe = /^[xX✓✔☑vV]$/;
            if (markRe.test(dv) && !sv) {
              rawCells[dsTableCols.dungIdx].lines = [{ text: 'Đúng', chunks: [{ text: 'Đúng', fmt: plainFmt() }] }];
            } else if (markRe.test(sv) && !dv) {
              rawCells[dsTableCols.saiIdx].lines = [{ text: 'Sai', chunks: [{ text: 'Sai', fmt: plainFmt() }] }];
            }
          }
        }

        const nonEmptyCells = rawCells.filter(c => c.lines.some(l => l.text.trim().length > 0));
        if (nonEmptyCells.length > 0) {
          if (nonEmptyCells.every(c => c.lines.length <= 1)) {
            const joinedChunks = [];
            const joinedTextParts = [];
            nonEmptyCells.forEach((cell, cIdx) => {
              if (cIdx > 0) { joinedTextParts.push('\t'); joinedChunks.push({ text: '\t', fmt: plainFmt() }); }
              const lObj = cell.lines[0];
              if (lObj) {
                joinedTextParts.push(lObj.text);
                joinedChunks.push(...lObj.chunks);
              }
            });
            pushLineEntry({ text: joinedTextParts.join(''), chunks: joinedChunks });
          } else if (nonEmptyCells.length >= 2 && nonEmptyCells[0].lines.length <= 1 && (nonEmptyCells[0].lines[0]?.text.length || 0) <= 30) {
            const c0 = nonEmptyCells[0].lines[0];
            const c1Lines = nonEmptyCells[1].lines;
            if (c0 && c1Lines.length > 0) {
              pushLineEntry({
                text: c0.text + '\t' + c1Lines[0].text,
                chunks: [...c0.chunks, { text: '\t', fmt: plainFmt() }, ...c1Lines[0].chunks]
              });
              for (let k = 1; k < c1Lines.length; k++) pushLineEntry(c1Lines[k]);
            }
            for (let ci = 2; ci < nonEmptyCells.length; ci++) {
              nonEmptyCells[ci].lines.forEach(l => pushLineEntry(l));
            }
          } else {
            nonEmptyCells.forEach(c => c.lines.forEach(l => pushLineEntry(l)));
          }
        }
      }
      continue;
    }
    if (/^<w:tc\b(?![^>]*\/>)/i.test(tok)) {
      scopeStack.push({ kind: 'tc', lines: [], tcPrDepth: 0, tcPrBuf: '', cellFmt: plainFmt() });
      continue;
    }
    if (/^<\/w:tc>/i.test(tok)) {
      const tcIdx = (() => {
        for (let i = scopeStack.length - 1; i >= 0; i--) if (scopeStack[i].kind === 'tc') return i;
        return -1;
      })();
      if (tcIdx !== -1) {
        const finishedTc = scopeStack.splice(tcIdx, scopeStack.length - tcIdx)[0];
        const cFmt = finishedTc.cellFmt;
        const cleanedLines = finishedTc.lines
          .filter(l => l.text.trim().length > 0)
          .map(l => (cFmt && (cFmt.hi || cFmt.b || cFmt.color || cFmt.u || cFmt.i))
            ? { ...l, chunks: (l.chunks || []).map(ch => ({ ...ch, fmt: mergeFmt(cFmt, ch.fmt) })) }
            : l);
        if (scopeStack.length > 0 && scopeStack[scopeStack.length - 1].kind === 'tr') {
          scopeStack[scopeStack.length - 1].cells.push({ lines: cleanedLines });
        } else {
          cleanedLines.forEach(l => pushLineEntry(l));
        }
      }
      continue;
    }
    if (scopeStack.length > 0 && scopeStack[scopeStack.length - 1].kind === 'tc') {
      const curTc = scopeStack[scopeStack.length - 1];
      if (/^<w:tcPr\b(?![^>]*\/>)/i.test(tok)) {
        curTc.tcPrDepth += 1;
        curTc.tcPrBuf = '';
        continue;
      }
      if (/^<\/w:tcPr>/i.test(tok)) {
        if (curTc.tcPrDepth > 0) curTc.tcPrDepth -= 1;
        if (curTc.tcPrDepth === 0 && curTc.tcPrBuf) {
          curTc.cellFmt = parseFmt(curTc.tcPrBuf, plainFmt());
          curTc.tcPrBuf = '';
        }
        continue;
      }
      if (curTc.tcPrDepth > 0) {
        curTc.tcPrBuf += tok;
        continue;
      }
    }

    if (/^<w:p\b(?![^>]*\/>)/i.test(tok)) {
      let tcBase = plainFmt();
      for (let si = scopeStack.length - 1; si >= 0; si--) {
        if (scopeStack[si].kind === 'tc' && scopeStack[si].cellFmt) {
          tcBase = { ...scopeStack[si].cellFmt };
          break;
        }
      }
      scopeStack.push({ kind: 'p', chunks: [], prefix: '', pPrDepth: 0, pPrBuf: '', rPrDepth: 0, rPrBuf: '', pBaseFmt: tcBase, curRunFmt: { ...tcBase } });
      continue;
    }
    if (/^<\/w:p>/i.test(tok)) {
      if (scopeStack.length > 0 && scopeStack[scopeStack.length - 1].kind === 'p') {
        const finished = scopeStack.pop();
        const paraLines = [{ text: '', chunks: [] }];
        for (const ch of finished.chunks) {
          const parts = String(ch.text || '').split('\n');
          for (let pi = 0; pi < parts.length; pi++) {
            if (pi > 0) paraLines.push({ text: '', chunks: [] });
            if (parts[pi]) {
              const target = paraLines[paraLines.length - 1];
              target.text += parts[pi];
              target.chunks.push({ text: parts[pi], fmt: ch.fmt });
            }
          }
        }
        const trimmedBody = paraLines.map(l => l.text).join('\n').trim();
        if (
          finished.prefix &&
          trimmedBody &&
          !/^(?:Câu(?:\s|$)|Bài(?:\s|$)|Question(?:\s|$)|PHẦN(?:\s|$)|Phần(?:\s|$)|[A-Da-d]\s*[.):](?:\s|$)|\d{1,3}\s*[.):](?:\s|$))/i.test(trimmedBody)
        ) {
          const pfx = finished.prefix + ' ';
          paraLines[0].text = pfx + paraLines[0].text;
          paraLines[0].chunks.unshift({ text: pfx, fmt: { ...finished.pBaseFmt } });
        }
        paraLines.forEach(l => pushLineEntry(l));
      }
      continue;
    }

    if (scopeStack.length > 0 && scopeStack[scopeStack.length - 1].kind === 'p') {
      const curPara = scopeStack[scopeStack.length - 1];
      if (/^<w:pPr\b(?![^>]*\/>)/i.test(tok)) {
        curPara.pPrDepth += 1;
        continue;
      }
      if (/^<\/w:pPr>/i.test(tok)) {
        if (curPara.pPrDepth > 0) curPara.pPrDepth -= 1;
        if (curPara.pPrDepth === 0 && curPara.pPrBuf) {
          const pStyleM = curPara.pPrBuf.match(/<w:pStyle\b[^>]*w:val=["']([^"']+)["']/i);
          const styleInfo = pStyleM ? styleNumMap[pStyleM[1]] : null;
          if (pStyleM && styleFmtMap[pStyleM[1]]) {
            curPara.pBaseFmt = mergeFmt(curPara.pBaseFmt, styleFmtMap[pStyleM[1]]);
          }
          const pRPrM = curPara.pPrBuf.match(/<w:rPr\b[^>]*>([\s\S]*?)<\/w:rPr>/i);
          if (pRPrM) {
            curPara.pBaseFmt = parseFmt(pRPrM[1], curPara.pBaseFmt);
          }
          curPara.curRunFmt = { ...curPara.pBaseFmt };
          const numPrM = curPara.pPrBuf.match(/<w:numPr\b[^>]*>([\s\S]*?)<\/w:numPr>/i);
          let numId = null;
          let ilvl = null;
          if (numPrM) {
            const nidM = numPrM[1].match(/<w:numId\b[^>]*w:val=["']([^"']+)["']/i);
            const ilvM = numPrM[1].match(/<w:ilvl\b[^>]*w:val=["'](\d+)["']/i);
            if (nidM) numId = nidM[1];
            if (ilvM) ilvl = ilvM[1];
          }
          if (numId !== '0') {
            const effNumId = numId || (styleInfo ? styleInfo.numId : null);
            const effIlvl = ilvl !== null ? ilvl : (numId ? '0' : (styleInfo ? styleInfo.ilvl : '0'));
            if (effNumId) {
              curPara.prefix = nextPrefixForNumPr(effNumId, effIlvl);
            }
          }
          curPara.pPrBuf = '';
        }
        continue;
      }
      if (curPara.pPrDepth > 0) {
        curPara.pPrBuf += tok;
        continue;
      }

      if (/^<w:r\b(?![^>]*\/>)/i.test(tok)) {
        curPara.curRunFmt = { ...curPara.pBaseFmt };
        continue;
      }
      if (/^<w:rPr\/>/i.test(tok)) {
        curPara.curRunFmt = { ...curPara.pBaseFmt };
        continue;
      }
      if (/^<w:rPr\b(?![^>]*\/>)/i.test(tok)) {
        curPara.rPrDepth += 1;
        curPara.rPrBuf = '';
        continue;
      }
      if (/^<\/w:rPr>/i.test(tok)) {
        if (curPara.rPrDepth > 0) curPara.rPrDepth -= 1;
        if (curPara.rPrDepth === 0) {
          const rStyleM = curPara.rPrBuf.match(/<w:rStyle\b[^>]*w:val=["']([^"']+)["']/i);
          const runBase = (rStyleM && styleFmtMap[rStyleM[1]]) ? mergeFmt(curPara.pBaseFmt, styleFmtMap[rStyleM[1]]) : curPara.pBaseFmt;
          curPara.curRunFmt = parseFmt(curPara.rPrBuf, runBase);
          curPara.rPrBuf = '';
        }
        continue;
      }
      if (curPara.rPrDepth > 0) {
        curPara.rPrBuf += tok;
        continue;
      }
    }

    if (/^<w:tab\b/i.test(tok)) pushChunk('\t', plainFmt());
    else if (/^<w:noBreakHyphen\b/i.test(tok)) pushChunk('-', plainFmt());
    else if (/^<(?:w:br|w:cr)\b/i.test(tok)) pushChunk('\n', plainFmt());
  }

  const annotatedLines = aiAnswerDetector.annotateDocxOptionKeys(outLines);
  return annotatedLines
    .join('\n')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map(l => l.replace(/[ \u00A0]+/g, ' ').replace(/ *\t+ */g, '   ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractTextFromDocxBuffer(buf) {
  const zipRes = readZipEntriesMap(buf, new Set(['word/document.xml', 'word/numbering.xml', 'word/styles.xml']));
  if (!zipRes) return { ok: false, errorCode: 'INVALID_ZIP', error: 'Không giải mã được cấu trúc ZIP của tệp Word (.docx).' };
  const docBuf = zipRes.entries['word/document.xml'];
  const numBuf = zipRes.entries['word/numbering.xml'];
  const stylesBuf = zipRes.entries['word/styles.xml'];
  const hasExcel = zipRes.names.some(n => n.toLowerCase() === 'xl/workbook.xml');
  if (!docBuf && hasExcel) {
    return { ok: false, isExcelZip: true, errorCode: 'IS_XLSX', error: 'Tệp này là bảng tính Excel (.xlsx), không phải Word.' };
  }
  if (!docBuf) {
    return { ok: false, errorCode: 'MISSING_DOC_XML', error: 'Tệp .docx không chứa nội dung văn bản word/document.xml.' };
  }

  const text = renderDocxDocumentXml(
    docBuf.toString('utf8'),
    numBuf ? numBuf.toString('utf8') : '',
    stylesBuf ? stylesBuf.toString('utf8') : ''
  );

  return { ok: true, text };
}

function decodeSmartTextBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return { ok: true, text: '', encoding: 'utf-8' };

  if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) {
    return { ok: true, text: buf.subarray(3).toString('utf8'), encoding: 'utf-8-bom' };
  }
  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) {
    return { ok: true, text: new TextDecoder('utf-16le').decode(buf.subarray(2)), encoding: 'utf-16le' };
  }
  if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) {
    return { ok: true, text: new TextDecoder('utf-16be').decode(buf.subarray(2)), encoding: 'utf-16be' };
  }

  const sampleLen = Math.min(buf.length, 400);
  let evenNulls = 0, oddNulls = 0;
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) {
      if (i % 2 === 0) evenNulls++;
      else oddNulls++;
    }
  }
  if (oddNulls > sampleLen * 0.2 && evenNulls < sampleLen * 0.05) {
    return { ok: true, text: new TextDecoder('utf-16le').decode(buf), encoding: 'utf-16le-nobom' };
  }
  if (evenNulls > sampleLen * 0.2 && oddNulls < sampleLen * 0.05) {
    return { ok: true, text: new TextDecoder('utf-16be').decode(buf), encoding: 'utf-16be-nobom' };
  }

  let ctrlCount = 0;
  for (let i = 0; i < sampleLen; i++) {
    const b = buf[i];
    if (b === 0 || (b < 32 && b !== 9 && b !== 10 && b !== 13)) ctrlCount++;
  }
  if (ctrlCount > Math.max(4, sampleLen * 0.04)) {
    return { ok: false, errorCode: 'BINARY_DATA', error: 'Tệp chứa dữ liệu nhị phân (không phải văn bản thuần).' };
  }

  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return { ok: true, text, encoding: 'utf-8' };
  } catch (e) {
    for (const enc of ['windows-1258', 'iso-8859-1']) {
      try {
        return { ok: true, text: new TextDecoder(enc).decode(buf), encoding: enc };
      } catch (err) {}
    }
    return { ok: true, text: buf.toString('utf8'), encoding: 'utf-8-lossy' };
  }
}

module.exports = {
  MIME_TYPES,
  COMPRESSIBLE_TYPES,
  decodeXmlEntities,
  readZipEntriesMap,
  renderDocxDocumentXml,
  extractTextFromDocxBuffer,
  decodeSmartTextBuffer
};
