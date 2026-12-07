/**
 * AI Answer Detector Engine (Isomorphic: Node.js & Browser)
 * Nhan dien dap an dung cho cau hoi trac nghiem, Dung/Sai, va Tra loi ngan khi tep de
 * chua ghi ro dap an hoac khi chay kiem tra cheo bang AI (Offline Curriculum/Math + Optional LLM API).
 */
(function (root) {
  'use strict';

  function foldVi(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .toLowerCase()
      .replace(/[^a-z0-9\s=+\-*/^%<>().,$]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function tokenizeVi(str) {
    const clean = foldVi(str).replace(/[=+\-*/^%<>().,$]/g, ' ');
    const stop = new Set([
      'la', 'gi', 'nao', 'sau', 'day', 'trong', 'cac', 'cua', 'cho', 'biet', 'hay',
      'chon', 'dap', 'an', 'dung', 'nhat', 'em', 'ban', 'co', 'the', 'duoc', 'mot',
      'nhung', 'voi', 've', 'khi', 'neu', 'thi', 'vao', 'ra', 'tu', 'den', 'tai',
      'cau', 'hoi', 'phat', 'bieu', 'menh', 'de', 'sau', 'khong', 'phai'
    ]);
    return clean.split(/\s+/).filter(w => w.length >= 2 && !stop.has(w));
  }

  function diceSimilarity(a, b) {
    const s1 = foldVi(a);
    const s2 = foldVi(b);
    if (!s1 || !s2) return 0;
    if (s1 === s2) return 1;
    const t1 = new Set(tokenizeVi(s1));
    const t2 = new Set(tokenizeVi(s2));
    if (t1.size === 0 || t2.size === 0) return 0;
    let inter = 0;
    t1.forEach(w => { if (t2.has(w)) inter += 1; });
    return (2 * inter) / (t1.size + t2.size);
  }

  function isNegativeStem(stemFolded) {
    return /(?:khong\s+phai|khong\s+dung|khong\s+thuoc|khong\s+co|sai|ngoai\s+tru|ngoai\s+ra\s+khong|khong\s+the\s+la|nao\s+khong\b)/.test(stemFolded);
  }

  // Safely evaluate basic arithmetic expression (numbers + + - * / ^ ( ) only)
  function safeEvalArithmetic(expr) {
    const norm = String(expr || '')
      .replace(/×/g, '*')
      .replace(/÷/g, '/')
      .replace(/:/g, '/')
      .replace(/\^/g, '**')
      .replace(/,/g, '.')
      .trim();
    if (!norm || !/^[0-9+\-*/().\s*]+$/.test(norm)) return null;
    if (/[*/]{3,}|\*\*.*\*\*/.test(norm)) return null;
    try {
      const val = Function('"use strict"; return (' + norm + ');')();
      return (typeof val === 'number' && Number.isFinite(val)) ? val : null;
    } catch (e) {
      return null;
    }
  }

  function formatNumClean(n) {
    if (!Number.isFinite(n)) return '';
    if (Math.abs(n - Math.round(n)) < 1e-7) return String(Math.round(n));
    return String(parseFloat(n.toFixed(4)));
  }

  function excelColToIdx(colStr) {
    let n = 0;
    const up = String(colStr || '').toUpperCase();
    for (let i = 0; i < up.length; i++) {
      n = n * 26 + (up.charCodeAt(i) - 64);
    }
    return n;
  }

  function idxToExcelCol(num) {
    let n = Math.floor(Number(num) || 0);
    if (n < 1) return '';
    let s = '';
    while (n > 0) {
      const rem = (n - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function shiftExcelCellRef(refToken, dCol, dRow) {
    const m = String(refToken || '').match(/^(\$?)([A-Z]{1,3})(\$?)(\d{1,5})$/i);
    if (!m) return null;
    const lockCol = m[1] === '$';
    const colIdx = excelColToIdx(m[2]);
    const lockRow = m[3] === '$';
    const rowIdx = parseInt(m[4], 10);
    const nextColIdx = lockCol ? colIdx : (colIdx + dCol);
    const nextRowIdx = lockRow ? rowIdx : (rowIdx + dRow);
    if (nextColIdx < 1 || nextRowIdx < 1) return null;
    return (lockCol ? '$' : '') + idxToExcelCol(nextColIdx) + (lockRow ? '$' : '') + String(nextRowIdx);
  }

  function normalizeFormulaCompare(str) {
    return String(str || '')
      .toUpperCase()
      .replace(/[\u00A0\s]+/g, '')
      .replace(/[.,;!?]+$/g, '')
      .trim();
  }

  // Deterministic solver for copying Excel formulas with relative/absolute/mixed refs
  function solveExcelCopyFormula(stemRaw) {
    const stem = String(stemRaw || '');
    const stemFold = foldVi(stem);
    if (!/(?:sao chep|copy|keo)\s*(?:cong thuc|o)|tu o\s*[a-z]{1,3}\d+/i.test(stemFold)) return null;

    const formulaM = stem.match(/(=[ \t]*(?:\$?[A-Z]{1,3}\$?\d+|[A-Z]+\s*\([^)]*\)|\d+(?:[.,]\d+)?|\([^)]*\))(?:[ \t]*[+\-*/^&,][ \t]*(?:\$?[A-Z]{1,3}\$?\d+|[A-Z]+\s*\([^)]*\)|\d+(?:[.,]\d+)?|\([^)]*\)))*)/i);
    if (!formulaM) return null;
    let rawFormula = formulaM[1].replace(/\s+/g, '').replace(/[.,;!?]+$/g, '').trim();
    if (!/\$?[A-Z]{1,3}\$?\d+/i.test(rawFormula)) return null;

    let dCol = null;
    let dRow = null;
    const strippedFormulaStem = stemFold.replace(foldVi(rawFormula), ' ');
    const srcM = strippedFormulaStem.match(/(?:tai o|o o|tu o|cua o|trong o)\s*([a-z]{1,3})(\d{1,5})\b/i)
      || strippedFormulaStem.match(/\bo\s*([a-z]{1,3})(\d{1,5})\b/i);
    const dstM = strippedFormulaStem.match(/(?:sang o|den o|toi o|vao o|xuong o|tai o|o)\s*([a-z]{1,3})(\d{1,5})\b/gi);
    if (srcM && dstM && dstM.length >= 1) {
      const lastDst = dstM[dstM.length - 1].match(/([a-z]{1,3})(\d{1,5})$/i);
      if (lastDst && (lastDst[1].toUpperCase() !== srcM[1].toUpperCase() || lastDst[2] !== srcM[2])) {
        dCol = excelColToIdx(lastDst[1]) - excelColToIdx(srcM[1]);
        dRow = parseInt(lastDst[2], 10) - parseInt(srcM[2], 10);
      }
    }
    if (dCol === null || dRow === null) {
      const downM = strippedFormulaStem.match(/xuong\s*(?:duoi\s*)?(\d+)\s*(?:dong|hang)/);
      const upM = strippedFormulaStem.match(/len\s*(?:tren\s*)?(\d+)\s*(?:dong|hang)/);
      const rightM = strippedFormulaStem.match(/sang\s*phai\s*(\d+)\s*cot/);
      const leftM = strippedFormulaStem.match(/sang\s*trai\s*(\d+)\s*cot/);
      if (downM || upM || rightM || leftM) {
        dRow = (downM ? parseInt(downM[1], 10) : 0) - (upM ? parseInt(upM[1], 10) : 0);
        dCol = (rightM ? parseInt(rightM[1], 10) : 0) - (leftM ? parseInt(leftM[1], 10) : 0);
      }
    }
    if (dCol === null || dRow === null) return null;

    let failedShift = false;
    const shifted = rawFormula.replace(/(\$?)([A-Z]{1,3})(\$?)(\d{1,5})\b/gi, (tok) => {
      const rep = shiftExcelCellRef(tok, dCol, dRow);
      if (!rep) { failedShift = true; return tok; }
      return rep;
    });
    if (failedShift) return null;
    const normalized = shifted.replace(/\s+/g, '').toUpperCase();
    return {
      formulaAnswer: normalized,
      explanation: `Khi sao chép công thức ${rawFormula} (dịch ${dCol} cột, ${dRow} hàng), các tham chiếu có dấu $ được giữ nguyên, địa chỉ tương đối thay đổi tương ứng → kết quả là ${normalized}.`
    };
  }

  // Evaluate spreadsheet/math deterministic questions
  function solveMathAndSpreadsheet(stemRaw) {
    const stem = String(stemRaw || '');
    const stemFold = foldVi(stem);

    // 0. Excel copy-formula address shift solver
    const copyRes = solveExcelCopyFormula(stem);
    if (copyRes) return { numericValue: null, formulaAnswer: copyRes.formulaAnswer, answerText: copyRes.formulaAnswer, explanation: copyRes.explanation };

    // 1. Excel formulas with explicit numeric arguments e.g. =SUM(2,4,6), =AVERAGE(4,6,8), =MAX(...), =MIN(...), =COUNT(...)
    const fnMatch = stem.match(/=\s*(SUM|AVERAGE|MAX|MIN|COUNT)\s*\(\s*([0-9.,;\s-]+)\s*\)/i);
    if (fnMatch) {
      const fnName = fnMatch[1].toUpperCase();
      const nums = fnMatch[2]
        .split(/[;,]+/)
        .map(s => parseFloat(s.trim().replace(',', '.')))
        .filter(n => Number.isFinite(n));
      if (nums.length > 0) {
        let val = null;
        if (fnName === 'SUM') val = nums.reduce((a, b) => a + b, 0);
        else if (fnName === 'AVERAGE') val = nums.reduce((a, b) => a + b, 0) / nums.length;
        else if (fnName === 'MAX') val = Math.max(...nums);
        else if (fnName === 'MIN') val = Math.min(...nums);
        else if (fnName === 'COUNT') val = nums.length;
        if (val !== null) {
          return {
            numericValue: val,
            answerText: formatNumClean(val),
            explanation: `Tính trực tiếp hàm ${fnName}(${nums.join(', ')}) = ${formatNumClean(val)}.`
          };
        }
      }
    }

    // 1B. Digital storage unit conversions (1 Byte = 8 bit; 1 KB = 1024 B; 1 MB = 1024 KB; 1 GB = 1024 MB)
    const unitConvM = stem.match(/(\d+(?:[.,]\d+)?)\s*(GB|MB|KB|Byte|B|bit)\b[^\n]{0,35}\b(?:bằng|đổi|là|sang|=)[^\n]{0,20}\b(?:bao nhiêu\s*)?(GB|MB|KB|Byte|bit)\b/i);
    if (unitConvM) {
      const qty = parseFloat(unitConvM[1].replace(',', '.'));
      const u1 = unitConvM[2].toUpperCase();
      const u2 = unitConvM[3].toUpperCase();
      const toBits = (v, u) => {
        if (u === 'BIT') return v;
        if (u === 'B' || u === 'BYTE') return v * 8;
        if (u === 'KB') return v * 1024 * 8;
        if (u === 'MB') return v * 1024 * 1024 * 8;
        if (u === 'GB') return v * 1024 * 1024 * 1024 * 8;
        return null;
      };
      const b1 = toBits(qty, u1);
      const b2Unit = toBits(1, u2);
      if (b1 !== null && b2Unit) {
        const resVal = b1 / b2Unit;
        return {
          numericValue: resVal,
          answerText: formatNumClean(resVal),
          explanation: `Quy đổi dung lượng: ${qty} ${unitConvM[2]} = ${formatNumClean(resVal)} ${unitConvM[3]}.`
        };
      }
    }

    // 2. Linear equation ax + b = c or x + b = c
    const eqM = stemFold.match(/(?:^|\s)(-?\d*(?:[.,]\d+)?)\s*x\s*([+-]\s*\d+(?:[.,]\d+)?)\s*=\s*(-?\d+(?:[.,]\d+)?)/);
    if (eqM) {
      const aStr = eqM[1];
      const a = (!aStr || aStr === '+') ? 1 : (aStr === '-' ? -1 : parseFloat(aStr.replace(',', '.')));
      const b = parseFloat(eqM[2].replace(/\s+/g, '').replace(',', '.'));
      const c = parseFloat(eqM[3].replace(',', '.'));
      if (Number.isFinite(a) && a !== 0 && Number.isFinite(b) && Number.isFinite(c)) {
        const xVal = (c - b) / a;
        return {
          numericValue: xVal,
          answerText: formatNumClean(xVal),
          explanation: `Giải phương trình ${a}x ${b >= 0 ? '+ ' + b : '- ' + Math.abs(b)} = ${c} ⇒ x = ${formatNumClean(xVal)}.`
        };
      }
    }

    // 3. Percentage: P% của X
    const pctM = stemFold.match(/(\d+(?:[.,]\d+)?)\s*%\s*cua\s*(\d+(?:[.,]\d+)?)/);
    if (pctM) {
      const p = parseFloat(pctM[1].replace(',', '.'));
      const x = parseFloat(pctM[2].replace(',', '.'));
      const val = (p / 100) * x;
      return { numericValue: val, answerText: formatNumClean(val), explanation: `${p}% của ${x} = ${formatNumClean(val)}.` };
    }

    // 4. Triangle third angle when 2 angles given
    const triM = stemFold.match(/tam giac[^\n]{0,60}(\d+(?:[.,]\d+)?)\s*(?:do|°)?[^\n]{0,25}(?:va|,)\s*(\d+(?:[.,]\d+)?)\s*(?:do|°)/);
    if (triM) {
      const a1 = parseFloat(triM[1].replace(',', '.'));
      const a2 = parseFloat(triM[2].replace(',', '.'));
      if (a1 > 0 && a2 > 0 && a1 + a2 < 180) {
        const a3 = 180 - a1 - a2;
        return { numericValue: a3, answerText: formatNumClean(a3), explanation: `Tổng 3 góc tam giác là 180° ⇒ góc còn lại = 180° - ${a1}° - ${a2}° = ${formatNumClean(a3)}°.` };
      }
    }

    // 5. Explicit arithmetic expression e.g. "Giá trị biểu thức 15 + 25" or "Kết quả phép tính 2^3 + 4"
    const exprM = stem.match(/(?:biểu thức|phép tính|kết quả|tính)\s*[:=]?\s*([0-9+\-*/^×÷().\s,]+?)(?=[?.,;\s]*(?:bằng|là|có giá trị|$))/i);
    if (exprM && /[+\-*/^×÷]/.test(exprM[1])) {
      const val = safeEvalArithmetic(exprM[1]);
      if (val !== null) {
        return { numericValue: val, answerText: formatNumClean(val), explanation: `Tính giá trị biểu thức ${exprM[1].trim()} = ${formatNumClean(val)}.` };
      }
    }

    return null;
  }

  // Score Excel cell reference classification questions ($A$1 vs $A1 / A$1 vs A1) without substring overlap bugs
  function scoreSpreadsheetAddressOption(stemFold, optRaw) {
    const asksAbsSymbol = /(?:ky hieu|ki hieu|ki tu|ky tu|dau)\s*(?:nao|gi)?[^\n]{0,35}(?:dia chi tuyet doi|co dinh|giu nguyen)/.test(stemFold);
    if (asksAbsSymbol) {
      const trimmedOpt = String(optRaw || '').trim();
      if (/^\$$|^dau\s*\$$|do\s*la|\(\$\)/i.test(foldVi(trimmedOpt))) return 12;
      if (/^[@#&%*!]$/.test(trimmedOpt)) return -6;
    }

    const tokens = String(optRaw || '').match(/\$?[A-Za-z]{1,3}\$?\d{1,5}\b/g) || [];
    if (tokens.length === 0) return 0;

    const absCount = tokens.filter(t => /^\$[A-Za-z]{1,3}\$\d+$/.test(t)).length;
    const mixedColLock = tokens.filter(t => /^\$[A-Za-z]{1,3}\d+$/.test(t)).length;
    const mixedRowLock = tokens.filter(t => /^[A-Za-z]{1,3}\$\d+$/.test(t)).length;
    const mixedCount = mixedColLock + mixedRowLock;
    const relCount = tokens.filter(t => /^[A-Za-z]{1,3}\d+$/.test(t)).length;

    if (/dia chi tuyet doi|co dinh ca cot va hang|khong thay doi ca cot.*hang|la dia chi tuyet doi/.test(stemFold) && !/hon hop|tuong doi/.test(stemFold)) {
      if (absCount > 0 && mixedCount === 0 && relCount === 0) return 12;
      if (absCount > 0) return 8;
      return -5;
    }
    if (/dia chi hon hop|chi co dinh.*(?:cot|hang)|mot dau \$/.test(stemFold)) {
      if (mixedCount > 0 && absCount === 0 && relCount === 0) return 12;
      if (mixedCount > 0 && absCount === 0) return 9;
      return -5;
    }
    if (/co dinh\s*(?:ten\s*)?cot/.test(stemFold) && !/hang/.test(stemFold)) {
      if (mixedColLock > 0) return 11;
      return -4;
    }
    if (/co dinh\s*(?:ten\s*)?hang/.test(stemFold) && !/cot/.test(stemFold)) {
      if (mixedRowLock > 0) return 11;
      return -4;
    }
    if (/dia chi tuong doi|thay doi ca cot va hang/.test(stemFold) && !/tuyet doi|hon hop/.test(stemFold)) {
      if (relCount > 0 && absCount === 0 && mixedCount === 0) return 12;
      return -5;
    }
    return 0;
  }

  // Curated Vietnamese THCS Knowledge Fact Rules (Tin hoc, Toan, KHTN, Van, Anh, Su-Dia, GDCD)
  const CURRICULUM_RULES = [
    // --- TIN HOC 6, 7, 8, 9 (SGK Ket noi tri thuc / Chan troi / Canh dieu) ---
    {
      stemRe: /(?:nho dau|uu diem|loi ich|vi sao).*(?:bang tinh|excel|chuong trinh bang tinh)|tinh toan tu dong.*(?:bang tinh|excel)/,
      preferRe: /(?:tu dong cap nhat|tu dong tinh toan|thay doi du lieu|du lieu.*thay doi|dia chi o|cong thuc chua dia chi|nho dung dia chi)/,
      avoidRe: /(?:mau sac|font chu|in an|luu tru hinh anh|chi tinh duoc mot lan)/,
      explanation: 'Chương trình bảng tính tự động tính toán lại kết quả khi dữ liệu ở các ô tham chiếu thay đổi.'
    },
    {
      stemRe: /(?:phim nao|nhan phim|phim tat|to hop phim).*(?:dia chi|tuyet doi)|(?:dia chi|tuyet doi).*(?:phim nao|phim tat|to hop phim)|chuyen nhanh.*dia chi.*tuyet doi/,
      preferRe: /\bf4\b/,
      avoidRe: /\bf[1235-9]\b|\bf1[0-2]\b/,
      explanation: 'Trong phần mềm bảng tính Excel, nhấn phím F4 để chuyển đổi nhanh giữa địa chỉ tương đối, tuyệt đối và hỗn hợp.'
    },
    {
      stemRe: /dia chi tuyet doi.*(?:dac diem|y nghia|khi sao chep)|khac biet.*dia chi tuyet doi.*tuong doi/,
      preferRe: /(?:khong thay doi|giu nguyen).*(?:sao chep|di chuyen)|ca cot va hang.*giu nguyen/,
      avoidRe: /(?:luon bi xoa|tu dong tang|thay doi theo vi tri moi)/,
      explanation: 'Địa chỉ tuyệt đối ($A$1) không thay đổi cả tên cột và tên hàng khi sao chép công thức.'
    },
    {
      stemRe: /dia chi tuong doi.*(?:dac diem|y nghia|khi sao chep)/,
      preferRe: /(?:tu dong thay doi|thay doi theo vi tri|giu nguyen vi tri tuong doi)/,
      avoidRe: /(?:khong bao gio thay doi|luon giu nguyen ca hang va cot)/,
      explanation: 'Địa chỉ tương đối tự động thay đổi theo vị trí ô đích khi sao chép công thức.'
    },
    {
      stemRe: /cong thuc.*(?:bat dau|dau nao|ky tu nao)|nhap cong thuc.*(?:bang tinh|excel)/,
      preferRe: /dau\s*=|^=$|bang\s*\(=\)|dau bang/,
      explanation: 'Mọi công thức trong bảng tính luôn phải bắt đầu bằng dấu bằng (=).'
    },
    {
      stemRe: /ham\s*sum\b|tinh tong.*(?:bang tinh|excel|ham nao)/,
      preferRe: /=\s*sum\(|tinh tong/,
      explanation: 'Hàm SUM dùng để tính tổng giá trị các ô dữ liệu.'
    },
    {
      stemRe: /ham\s*average\b|trung binh cong.*(?:bang tinh|excel|ham nao)/,
      preferRe: /=\s*average\(|trung binh cong/,
      explanation: 'Hàm AVERAGE dùng để tính giá trị trung bình cộng.'
    },
    {
      stemRe: /ham\s*max\b|gia tri lon nhat.*(?:bang tinh|excel|ham nao)/,
      preferRe: /=\s*max\(|lon nhat/,
      explanation: 'Hàm MAX dùng để tìm giá trị lớn nhất.'
    },
    {
      stemRe: /ham\s*min\b|gia tri nho nhat.*(?:bang tinh|excel|ham nao)/,
      preferRe: /=\s*min\(|nho nhat/,
      explanation: 'Hàm MIN dùng để tìm giá trị nhỏ nhất.'
    },
    {
      stemRe: /ham\s*count\b|dem so o chua so/,
      preferRe: /=\s*count\(|dem so/,
      explanation: 'Hàm COUNT dùng để đếm số ô chứa giá trị số.'
    },
    {
      stemRe: /(?:the nao|tab nao|dai lenh|nhom lenh|lenh nao).*(?:sap xep|loc|sort|filter)|(?:sap xep|loc|sort|filter).*(?:the nao|tab nao|dai lenh|nhom lenh)/,
      preferRe: /\bdata\b|du lieu|sort\s*&\s*filter/,
      avoidRe: /^(?:home|insert|view|page layout|formulas)$/,
      explanation: 'Các lệnh sắp xếp (Sort) và lọc dữ liệu (Filter) nằm trong thẻ Data (Dữ liệu).'
    },
    {
      stemRe: /my data has headers|hop thoai sort.*tieu de|dong tieu de.*sap xep/,
      preferRe: /(?:bo qua.*hang tieu de|co hang tieu de|khong sap xep dong tieu de)/,
      explanation: 'Tùy chọn "My data has headers" báo cho Excel biết bảng có dòng tiêu đề để không bị đảo vị trí khi sắp xếp.'
    },
    {
      stemRe: /(?:bieu tuong|hinh anh).*(?:loc|filter\b)|(?:loc|filter\b).*(?:bieu tuong|hinh anh|hinh gi)/,
      preferRe: /(?:cai pheu|hinh pheu|pheu)/,
      explanation: 'Nút lệnh lọc dữ liệu (Filter) trong Excel có biểu tượng hình cái phễu.'
    },
    {
      stemRe: /(?:loc du lieu|filter\b).*(?:bang tinh|excel|de lam gi|muc dich|ket qua|cac hang)/,
      preferRe: /(?:hien thi.*tho?a man|chi.*cac hang.*dieu kien|bi an di|an bot.*khong tho?a man)/,
      avoidRe: /(?:bi xoa|xoa vinh vien|mat du lieu|thay doi gia tri)/,
      explanation: 'Lọc dữ liệu (Filter) chỉ hiển thị các hàng thỏa mãn điều kiện và tạm ẩn (không xóa) các hàng còn lại.'
    },
    {
      stemRe: /(?:bo che do loc|thoat.*loc|hien thi lai.*sau khi loc|xoa bo loc)/,
      preferRe: /\bclear\b|select all|nhap lai.*filter|tat.*filter/,
      explanation: 'Để hiển thị lại toàn bộ dữ liệu sau khi lọc, chọn Clear Filter hoặc nhấp lại vào nút Filter.'
    },
    {
      stemRe: /(?:tang dan|nho den lon|thap den cao).*(?:sap xep|sort)|(?:sap xep|sort).*(?:tang dan|nho den lon|thap den cao)/,
      preferRe: /(?:a\s*->?\s*z|a\s*to\s*z|smallest to largest|oldest to newest|tang dan)/,
      avoidRe: /(?:z\s*->?\s*a|z\s*to\s*a|largest to smallest)/,
      explanation: 'Sắp xếp tăng dần tương ứng với Sort A to Z / Sort Smallest to Largest.'
    },
    {
      stemRe: /(?:giam dan|lon den nho|cao xuong thap|cao den thap).*(?:sap xep|sort)|(?:sap xep|sort).*(?:giam dan|lon den nho|cao xuong thap|cao den thap)/,
      preferRe: /(?:z\s*->?\s*a|z\s*to\s*a|largest to smallest|newest to oldest|giam dan)/,
      avoidRe: /(?:a\s*->?\s*z|a\s*to\s*z|smallest to largest)/,
      explanation: 'Sắp xếp giảm dần tương ứng với Sort Z to A / Sort Largest to Smallest.'
    },
    {
      stemRe: /(?:sap xep du lieu|sort\b).*(?:bang tinh|excel|muc dich|thu tu)/,
      preferRe: /(?:tang dan.*giam dan|hoan doi vi tri cac hang|a.*z|data.*sort)/,
      explanation: 'Sắp xếp dữ liệu (Sort) bố trí lại các hàng theo thứ tự tăng dần hoặc giảm dần.'
    },
    {
      stemRe: /bieu do hinh tron|pie chart/,
      preferRe: /(?:ti le phan tram|ti le %|phan bo trong tong the|so sanh phan tram)/,
      explanation: 'Biểu đồ hình tròn thích hợp để mô tả tỉ lệ phần trăm của từng phần so với tổng thể.'
    },
    {
      stemRe: /bieu do hinh cot|bieu do cot|column chart/,
      preferRe: /(?:so sanh du lieu|so sanh giua cac nhom|cac cot)/,
      explanation: 'Biểu đồ hình cột dùng để so sánh dữ liệu có trong nhiều cột/nhóm.'
    },
    {
      stemRe: /bieu do duong|doan thang|line chart/,
      preferRe: /(?:xu huong|bien doi theo thoi gian|tang giam)/,
      explanation: 'Biểu đồ đường (đoạn thẳng) dùng để quan sát xu hướng biến đổi theo thời gian.'
    },
    {
      stemRe: /thiet bi.*(?:nhap du lieu|dau vao|input)/,
      preferRe: /(?:ban phim|chuot|micro|may quet|scanner|webcam|ban ve cam ung)/,
      explanation: 'Bàn phím, chuột, micro, máy quét là các thiết bị vào (nhập dữ liệu).'
    },
    {
      stemRe: /thiet bi.*(?:xuat du lieu|dau ra|output)/,
      preferRe: /(?:man hinh|may in|loa|may chieu|tai nghe)/,
      explanation: 'Màn hình, máy in, loa, máy chiếu là các thiết bị ra (xuất thông tin).'
    },
    {
      stemRe: /don vi.*(?:nho nhat|co ban).*luong thong tin/,
      preferRe: /\bbit\b/,
      explanation: 'Bit là đơn vị nhỏ nhất đo dung lượng thông tin (nhận giá trị 0 hoặc 1).'
    },
    {
      stemRe: /1\s*byte.*(?:bao nhieu|bang).*bit|mot\s*byte.*bit/,
      preferRe: /\b8\s*bit\b|^8$/,
      explanation: '1 Byte = 8 bit.'
    },
    {
      stemRe: /1\s*kb\b.*(?:bao nhieu|bang).*byte/,
      preferRe: /\b1024\b/,
      explanation: '1 KB = 1024 Byte.'
    },
    {
      stemRe: /thuat toan la gi|tinh chat.*thuat toan/,
      preferRe: /(?:day cac chi dan|huu han buoc|tinh dung|xac dinh|hieu qua)/,
      explanation: 'Thuật toán là dãy hữu hạn các bước chỉ dẫn rõ ràng để giải quyết bài toán.'
    },
    {
      stemRe: /ctrl\s*\+\s*c\b/,
      preferRe: /(?:sao chep|copy)/,
      explanation: 'Ctrl + C là tổ hợp phím sao chép.'
    },
    {
      stemRe: /ctrl\s*\+\s*v\b/,
      preferRe: /(?:dan|paste)/,
      explanation: 'Ctrl + V là tổ hợp phím dán.'
    },
    {
      stemRe: /ctrl\s*\+\s*x\b/,
      preferRe: /(?:cat|cut|di chuyen)/,
      explanation: 'Ctrl + X là tổ hợp phím cắt.'
    },
    {
      stemRe: /ctrl\s*\+\s*z\b/,
      preferRe: /(?:hoan tac|quay lai|undo)/,
      explanation: 'Ctrl + Z là tổ hợp phím hoàn tác (Undo).'
    },
    {
      stemRe: /ctrl\s*\+\s*b\b/,
      preferRe: /(?:in dam|boi dam|chu dam|bold)/,
      explanation: 'Ctrl + B bật/tắt định dạng chữ in đậm.'
    },
    {
      stemRe: /ctrl\s*\+\s*i\b/,
      preferRe: /(?:in nghieng|chu nghieng|italic)/,
      explanation: 'Ctrl + I bật/tắt định dạng chữ in nghiêng.'
    },
    {
      stemRe: /ctrl\s*\+\s*u\b/,
      preferRe: /(?:gach chan|underline)/,
      explanation: 'Ctrl + U bật/tắt gạch chân chữ.'
    },
    {
      stemRe: /giao tiep.*khong gian mang|van hoa ung xu.*mang|bat nat qua mang|bao mat.*mat khau/,
      preferRe: /(?:ton trong|lich su|bao cao nguoi lon|khong chia se mat khau|chinh danh|khong xuc pham|mat khau manh)/,
      explanation: 'Ứng xử văn minh trên mạng đòi hỏi tôn trọng, lịch sự, bảo mật thông tin và không chia sẻ mật khẩu.'
    },
    {
      stemRe: /ban quyen|quyen tac gia|dao van/,
      preferRe: /(?:xin phep|trich dan nguon|ton trong quyen tac gia|khong sao chep trai phep)/,
      explanation: 'Tôn trọng bản quyền là trích dẫn rõ nguồn và không tự ý sao chép, phân phối trái phép.'
    },
    // --- TOAN HOC THCS ---
    {
      stemRe: /so nguyen to chan/,
      preferRe: /\bso\s*2\b|^2$/,
      explanation: 'Số 2 là số nguyên tố chẵn duy nhất.'
    },
    {
      stemRe: /tong (?:ba|3) goc.*tam giac/,
      preferRe: /180/,
      explanation: 'Tổng ba góc trong một tam giác bằng 180°.'
    },
    {
      stemRe: /tong (?:bon|4) goc.*tu giac/,
      preferRe: /360/,
      explanation: 'Tổng các góc của một tứ giác bằng 360°.'
    },
    {
      stemRe: /chia het cho (?:ca\s*)?2\s*va\s*5/,
      preferRe: /(?:tan cung la 0|chu so tan cung.*0)/,
      explanation: 'Số chia hết cho cả 2 và 5 có chữ số tận cùng là 0.'
    },
    {
      stemRe: /chia het cho\s*9\b/,
      preferRe: /tong cac chu so.*chia het cho 9/,
      explanation: 'Số có tổng các chữ số chia hết cho 9 thì chia hết cho 9.'
    },
    {
      stemRe: /dinh li pytago|tam giac vuong.*canh huyen/,
      preferRe: /(?:binh phuong canh huyen bang tong binh phuong|c\^?2\s*=\s*a\^?2\s*\+\s*b\^?2)/,
      explanation: 'Trong tam giác vuông, bình phương cạnh huyền bằng tổng bình phương hai cạnh góc vuông.'
    },
    // --- KHTN (LY - HOA - SINH) ---
    {
      stemRe: /dinh luat om|cuong do dong dien.*hieu dien the/,
      preferRe: /(?:i\s*=\s*u\s*\/\s*r|ti le thuan voi hieu dien the|ti le nghich voi dien tro)/,
      explanation: 'Hệ thức định luật Ôm: I = U / R.'
    },
    {
      stemRe: /don vi.*dien tro\b/,
      preferRe: /\bom\b|ohm|ω/,
      explanation: 'Đơn vị đo điện trở là Ôm (Ω).'
    },
    {
      stemRe: /don vi.*cuong do dong dien\b/,
      preferRe: /\bampe\b|\bampere\b|\ba\b/,
      explanation: 'Đơn vị cường độ dòng điện là Ampe (A).'
    },
    {
      stemRe: /don vi.*hieu dien the\b/,
      preferRe: /\bvon\b|\bvolt\b|\bv\b/,
      explanation: 'Đơn vị hiệu điện thế là Vôn (V).'
    },
    {
      stemRe: /don vi.*(?:luc|trong luong)\b/,
      preferRe: /niuton|newton|\bn\b/,
      explanation: 'Đơn vị đo lực là Niutơn (N).'
    },
    {
      stemRe: /(?:dung dich|moi truong)\s*(?:axit|acid).*ph|ph\s*<\s*7/,
      preferRe: /ph\s*<\s*7|nho hon 7|axit|acid|quy tim.*do/,
      explanation: 'Dung dịch axit có pH < 7 và làm quỳ tím hóa đỏ.'
    },
    {
      stemRe: /(?:dung dich|moi truong)\s*(?:bazo|kiem).*ph|ph\s*>\s*7/,
      preferRe: /ph\s*>\s*7|lon hon 7|bazo|kiem|quy tim.*xanh/,
      explanation: 'Dung dịch bazơ (kiềm) có pH > 7 và làm quỳ tím hóa xanh.'
    },
    {
      stemRe: /quang hop.*cay xanh|qua trinh quang hop/,
      preferRe: /(?:co2.*o2|khi cacbonic.*oxi|chat diep luc|anh sang mat troi)/,
      explanation: 'Quá trình quang hợp hấp thụ CO2 và giải phóng O2 dưới tác dụng ánh sáng và chất diệp lục.'
    },
    {
      stemRe: /khoi luong rieng.*cong thuc|cong thuc.*khoi luong rieng/,
      preferRe: /d\s*=\s*m\s*\/\s*v|m\s*chia\s*v/,
      explanation: 'Công thức khối lượng riêng: D = m / V.'
    },
    // --- NGU VAN / LICH SU / DIA LI / GDCD ---
    {
      stemRe: /the tho luc bat/,
      preferRe: /(?:sau.*tam|6.*8|dong 6 chu.*dong 8 chu)/,
      explanation: 'Thể thơ lục bát gồm cặp câu 6 tiếng và 8 tiếng xen kẽ.'
    },
    {
      stemRe: /chien thang bach dang.*938|ngo quyen.*938/,
      preferRe: /ngo quyen|nam\s*938|nam han|coc go/,
      explanation: 'Năm 938, Ngô Quyền lãnh đạo chiến thắng Bạch Đằng đánh bại quân Nam Hán.'
    },
    {
      stemRe: /khi hau viet nam/,
      preferRe: /nhiet doi am gio mua/,
      explanation: 'Việt Nam có khí hậu nhiệt đới ẩm gió mùa.'
    }
  ];

  // English grammar heuristics for MCQs
  function scoreEnglishOption(stem, opt) {
    const s = ' ' + String(stem || '').toLowerCase() + ' ';
    const o = String(opt || '').trim().toLowerCase();
    let score = 0;
    if (/(?:yesterday|last\s+(?:week|month|year|night|sunday)|ago\b|in\s+19\d\d|in\s+20[01]\d)/.test(s)) {
      if (/\b(?:was|were|did|didn't|went|had|saw|wrote|took|made|came)\b|[a-z]{2,}ed\b/.test(o)) score += 3;
    }
    if (/(?:at\s+the\s+moment|right\s+now|listen!|look!)/.test(s)) {
      if (/\b(?:am|is|are)\s+[a-z]+ing\b/.test(o)) score += 3;
    }
    if (/(?:since\s+|for\s+\d+|already|yet\b|just\b|ever\b|never\b)/.test(s)) {
      if (/\b(?:have|has|haven't|hasn't)\b/.test(o)) score += 3;
    }
    if (/(?:enjoy|like|love|hate|mind|avoid|suggest|keep|finish|look\s+forward\s+to)\s+_+/.test(s)) {
      if (/^[a-z]+ing\b/.test(o)) score += 3;
    }
    if (/\bthan\b/.test(s)) {
      if (/\bmore\s+|\w+er\b|\bbetter\b|\bworse\b/.test(o)) score += 2.5;
    }
    if (/\bused\s+to\s+_+/.test(s)) {
      if (!/ing$|ed$/.test(o)) score += 2;
    }
    return score;
  }

  function detectSingleMCQ(q, refBank) {
    const opts = Array.isArray(q.options) ? q.options : [];
    if (opts.length === 0) {
      return { correctAnswer: 0, answerSource: 'unverified', confidence: 'low', explanation: '' };
    }
    const stem = String(q.questionText || '');
    const stemFold = foldVi(stem);
    const negative = isNegativeStem(stemFold);

    // 1. Check reference question bank similarity
    let bestRef = null;
    let bestRefSim = 0;
    for (const rq of refBank) {
      if (!rq || (rq.type || 'trac_nghiem') !== 'trac_nghiem') continue;
      const rqText = rq.questionText || rq.qText || rq.question || '';
      const sim = diceSimilarity(stem, rqText);
      if (sim > bestRefSim && sim >= 0.72) {
        bestRefSim = sim;
        bestRef = rq;
      }
    }
    if (bestRef && Array.isArray(bestRef.options) && typeof bestRef.correctAnswer === 'number') {
      const targetOpt = bestRef.options[bestRef.correctAnswer];
      if (targetOpt) {
        let bestOptIdx = -1;
        let bestOptSim = 0;
        opts.forEach((o, i) => {
          const s = diceSimilarity(o, targetOpt);
          if (s > bestOptSim) { bestOptSim = s; bestOptIdx = i; }
        });
        if (bestOptIdx !== -1 && bestOptSim >= 0.65) {
          return {
            correctAnswer: bestOptIdx,
            answerSource: 'ai_curriculum',
            confidence: 'high',
            explanation: bestRef.explanation || 'AI đối chiếu khớp kiến thức chuẩn trong ngân hàng chương trình THCS.'
          };
        }
      }
    }

    // 2. Deterministic Math & Spreadsheet Solver (formula copy + numeric solver)
    const mathRes = solveMathAndSpreadsheet(stem);
    if (mathRes && mathRes.formulaAnswer) {
      const targetNorm = normalizeFormulaCompare(mathRes.formulaAnswer);
      const matchIdx = opts.findIndex(o => {
        const optNorm = normalizeFormulaCompare(o);
        return optNorm === targetNorm || optNorm.endsWith(targetNorm) || targetNorm === ('=' + optNorm);
      });
      if (matchIdx !== -1) {
        return {
          correctAnswer: matchIdx,
          answerSource: 'ai_solver',
          confidence: 'high',
          explanation: mathRes.explanation
        };
      }
    }
    if (mathRes && mathRes.numericValue !== null) {
      const targetNum = mathRes.numericValue;
      let matchIdx = -1;
      for (let i = 0; i < opts.length; i++) {
        const cleanOpt = String(opts[i] || '').replace(/^(?:đáp án\s*)?/i, '').trim();
        const numMatch = cleanOpt.match(/-?\d+(?:[.,]\d+)?/);
        if (numMatch) {
          const v = parseFloat(numMatch[0].replace(',', '.'));
          if (Number.isFinite(v) && Math.abs(v - targetNum) < 1e-4) {
            matchIdx = i;
            break;
          }
        }
      }
      if (matchIdx !== -1) {
        return {
          correctAnswer: matchIdx,
          answerSource: 'ai_solver',
          confidence: 'high',
          explanation: mathRes.explanation
        };
      }
    }

    // 3. Curriculum Rule Engine + Cell-Reference Scorer + Linguistic Cue Scorer
    const scores = opts.map((opt) => {
      const optFold = foldVi(opt);
      let sc = 0;

      const addrSc = scoreSpreadsheetAddressOption(stemFold, opt);
      if (addrSc !== 0) {
        sc += negative ? -addrSc : addrSc;
      }

      for (const rule of CURRICULUM_RULES) {
        if (rule.stemRe.test(stemFold)) {
          const hitPref = rule.preferRe && rule.preferRe.test(optFold);
          const hitAvoid = rule.avoidRe && rule.avoidRe.test(optFold);
          if (hitPref && !hitAvoid) {
            sc += negative ? -8 : 10;
          } else if (hitAvoid) {
            sc += negative ? 6 : -5;
          }
        }
      }

      // English grammar heuristic
      sc += scoreEnglishOption(stem, opt);

      // Token relevance overlap with stem (slight tie-breaker)
      const stemToks = new Set(tokenizeVi(stem));
      const optToks = tokenizeVi(opt);
      let overlap = 0;
      optToks.forEach(t => { if (stemToks.has(t)) overlap += 0.25; });
      sc += negative ? -overlap : overlap;

      // Positive vs negative structural cues
      if (/^(?:ca\s+[a-d]|tat ca\s+cac\s+(?:phuong an|y|dap an)\s+tren)/i.test(optFold)) {
        sc += negative ? -2 : 0.8;
      }
      return sc;
    });

    let maxIdx = 0;
    let maxVal = scores[0];
    let secondVal = -Infinity;
    for (let i = 1; i < scores.length; i++) {
      if (scores[i] > maxVal) {
        secondVal = maxVal;
        maxVal = scores[i];
        maxIdx = i;
      } else if (scores[i] > secondVal) {
        secondVal = scores[i];
      }
    }

    const clearWinner = (maxVal >= 2.5 && (maxVal - secondVal) >= 1.5);
    if (clearWinner) {
      let ruleExp = '';
      for (const rule of CURRICULUM_RULES) {
        if (rule.stemRe.test(stemFold)) {
          ruleExp = rule.explanation;
          break;
        }
      }
      return {
        correctAnswer: maxIdx,
        answerSource: 'ai_solver',
        confidence: maxVal >= 8 ? 'high' : 'medium',
        explanation: ruleExp || 'AI phân tích ngữ nghĩa và kiến thức môn học THCS để xác định phương án phù hợp nhất.'
      };
    }

    return {
      correctAnswer: q.correctAnswer !== undefined ? q.correctAnswer : 0,
      answerSource: 'unverified',
      confidence: 'low',
      explanation: q.explanation || ''
    };
  }

  function detectSingleDungSai(q, refBank) {
    const items = Array.isArray(q.items) ? q.items : [];
    if (items.length === 0) return { items, answerSource: 'unverified', confidence: 'low' };
    const stem = String(q.questionText || '');
    const stemFold = foldVi(stem);

    // Check bank similarity
    let bestRef = null;
    let bestSim = 0;
    for (const rq of refBank) {
      if (!rq || (rq.type || '') !== 'dung_sai') continue;
      const rqText = rq.questionText || rq.qText || rq.question || '';
      const sim = diceSimilarity(stem, rqText);
      if (sim > bestSim && sim >= 0.72) {
        bestSim = sim;
        bestRef = rq;
      }
    }
    if (bestRef) {
      const refItems = bestRef.items || (Array.isArray(bestRef.options) ? bestRef.options.map((t, idx) => ({
        text: t,
        isCorrect: Array.isArray(bestRef.correctAnswer) ? !!bestRef.correctAnswer[idx] : true
      })) : []);
      if (refItems.length > 0) {
        let matchedCount = 0;
        const nextItems = items.map(it => {
          let bestM = null;
          let bestItemSim = 0;
          for (const ri of refItems) {
            const s = diceSimilarity(it.text, ri.text);
            if (s > bestItemSim) { bestItemSim = s; bestM = ri; }
          }
          if (bestM && bestItemSim >= 0.65) {
            matchedCount += 1;
            return { ...it, isCorrect: !!bestM.isCorrect };
          }
          return it;
        });
        if (matchedCount >= Math.ceil(items.length / 2)) {
          return {
            items: nextItems,
            answerSource: 'ai_curriculum',
            confidence: 'high',
            explanation: bestRef.explanation || 'AI đối chiếu khớp phát biểu Đúng/Sai chuẩn trong chương trình THCS.'
          };
        }
      }
    }

    // Evaluate each statement with factual cues & contradiction checks
    let confidentItems = 0;
    const nextItems = items.map((it) => {
      const itFold = foldVi(it.text || '');
      const combined = stemFold + ' ' + itFold;
      // 1. Check curriculum factual rules against statement
      for (const rule of CURRICULUM_RULES) {
        if (rule.stemRe.test(combined)) {
          if (rule.avoidRe && rule.avoidRe.test(itFold)) {
            confidentItems += 1;
            return { ...it, isCorrect: false };
          }
          if (rule.preferRe && rule.preferRe.test(itFold)) {
            confidentItems += 1;
            return { ...it, isCorrect: true };
          }
        }
      }
      // 2. Absolute-false exaggeration heuristics commonly used in Vietnamese Đúng/Sai distractors
      if (/(?:chi\s+duy\s+nhat\s+mot|khong\s+bao\s+gio\s+thay\s+doi|hoan\s+toan\s+khong\s+the|khong\s+the\s+loc\s+duoc|chi\s+loc\s+duoc\s+cot|luon\s+sai|khong\s+can\s+dau\s*=)/.test(itFold)) {
        confidentItems += 1;
        return { ...it, isCorrect: false };
      }
      return it;
    });

    return {
      items: nextItems,
      answerSource: confidentItems > 0 ? 'ai_solver' : 'unverified',
      confidence: confidentItems === items.length ? 'high' : (confidentItems > 0 ? 'medium' : 'low')
    };
  }

  function detectSingleShortAnswer(q, refBank) {
    const stem = String(q.questionText || '');
    const mathRes = solveMathAndSpreadsheet(stem);
    if (mathRes && mathRes.answerText) {
      return {
        correctAnswer: mathRes.answerText,
        correctAnswerText: mathRes.answerText,
        answerSource: 'ai_solver',
        confidence: 'high',
        explanation: mathRes.explanation
      };
    }
    let bestRef = null;
    let bestSim = 0;
    for (const rq of refBank) {
      if (!rq || (rq.type || '') !== 'tra_loi_ngan') continue;
      const sim = diceSimilarity(stem, rq.questionText || rq.qText || '');
      if (sim > bestSim && sim >= 0.75) { bestSim = sim; bestRef = rq; }
    }
    if (bestRef && (bestRef.correctAnswerText || bestRef.correctAnswer)) {
      const ans = String(bestRef.correctAnswerText || bestRef.correctAnswer);
      return {
        correctAnswer: ans,
        correctAnswerText: ans,
        answerSource: 'ai_curriculum',
        confidence: 'high',
        explanation: bestRef.explanation || ''
      };
    }
    return {
      correctAnswer: q.correctAnswer || '',
      correctAnswerText: q.correctAnswerText || q.correctAnswer || '',
      answerSource: 'unverified',
      confidence: 'low'
    };
  }

  function detectBatchLocal(questions, context = {}) {
    const list = Array.isArray(questions) ? questions : [];
    const refBank = Array.isArray(context.referenceQuestions) ? context.referenceQuestions : [];
    let solvedByAiCount = 0;
    let fileKeyCount = 0;
    let unverifiedCount = 0;

    const updated = list.map((q) => {
      if (!q) return q;
      if (q.hasExplicitKey) {
        fileKeyCount += 1;
        return { ...q, answerSource: q.answerSource || 'file_key', answerConfidence: 'high' };
      }
      const qType = q.type || 'trac_nghiem';
      if (qType === 'tu_luan') {
        return { ...q, answerSource: q.answerSource || 'essay', answerConfidence: 'high' };
      }
      if (qType === 'trac_nghiem') {
        const res = detectSingleMCQ(q, refBank);
        if (res.answerSource === 'unverified') unverifiedCount += 1;
        else solvedByAiCount += 1;
        return {
          ...q,
          correctAnswer: res.correctAnswer,
          answerSource: res.answerSource,
          answerConfidence: res.confidence,
          explanation: q.explanation || res.explanation || ''
        };
      }
      if (qType === 'dung_sai') {
        const res = detectSingleDungSai(q, refBank);
        if (res.answerSource === 'unverified') unverifiedCount += 1;
        else solvedByAiCount += 1;
        return {
          ...q,
          items: res.items,
          answerSource: res.answerSource,
          answerConfidence: res.confidence,
          explanation: q.explanation || res.explanation || ''
        };
      }
      if (qType === 'tra_loi_ngan') {
        const res = detectSingleShortAnswer(q, refBank);
        if (res.answerSource === 'unverified') unverifiedCount += 1;
        else solvedByAiCount += 1;
        return {
          ...q,
          correctAnswer: res.correctAnswer,
          correctAnswerText: res.correctAnswerText,
          answerSource: res.answerSource,
          answerConfidence: res.confidence,
          explanation: q.explanation || res.explanation || ''
        };
      }
      return q;
    });

    return {
      questions: updated,
      stats: { total: updated.length, fileKeyCount, solvedByAiCount, unverifiedCount }
    };
  }

  function parseDocxRunFmt(rPrXml, baseFmt = null) {
    const out = baseFmt
      ? { b: !!baseFmt.b, i: !!baseFmt.i, u: !!baseFmt.u, hi: !!baseFmt.hi, color: baseFmt.color || '' }
      : { b: false, i: false, u: false, hi: false, color: '' };
    const src = String(rPrXml || '');
    if (!src) return out;

    const bTag = src.match(/<w:b\b([^>]*)>/i);
    if (bTag) {
      out.b = !/w:val=["'](?:0|false|off)["']/i.test(bTag[1]);
    }
    const iTag = src.match(/<w:i\b([^>]*)>/i);
    if (iTag) {
      out.i = !/w:val=["'](?:0|false|off)["']/i.test(iTag[1]);
    }
    const uTag = src.match(/<w:u\b([^>]*)>/i);
    if (uTag) {
      out.u = !/w:val=["'](?:none|0|false|off)["']/i.test(uTag[1]);
    }

    const hiTag = src.match(/<w:highlight\b([^>]*)>/i);
    if (hiTag) {
      out.hi = !/w:val=["']none["']/i.test(hiTag[1]);
    } else {
      const shdM = src.match(/<w:shd\b[^>]*w:fill=["']([^"']+)["']/i);
      if (shdM) {
        const fill = shdM[1].replace(/^#/, '').trim().toUpperCase();
        if (fill && !['AUTO', 'FFFFFF', 'F8FAFC', 'F1F5F9', 'EEEEEE', '000000', 'NONE'].includes(fill)) {
          out.hi = true;
        }
      }
    }

    const colTag = src.match(/<w:color\b([^>]*)>/i);
    if (colTag) {
      const attrs = colTag[1];
      const valM = attrs.match(/w:val=["']([^"']+)["']/i);
      const themeM = attrs.match(/w:themeColor=["']([^"']+)["']/i);
      const rawHex = valM ? valM[1].replace(/^#/, '').trim().toUpperCase() : '';
      let parsedHex = '';
      if (/^[0-9A-F]{6}$/.test(rawHex)) {
        const r = parseInt(rawHex.slice(0, 2), 16);
        const g = parseInt(rawHex.slice(2, 4), 16);
        const bl = parseInt(rawHex.slice(4, 6), 16);
        const maxC = Math.max(r, g, bl);
        const minC = Math.min(r, g, bl);
        const isGrayDarkOrWhite = (maxC - minC < 26 && (maxC < 110 || minC > 235));
        if (!isGrayDarkOrWhite) parsedHex = rawHex;
      }
      if (parsedHex) {
        out.color = parsedHex;
      } else if (themeM && /^(?:accent[1-6]|hyperlink|followedHyperlink)$/i.test(themeM[1]) && !/^(?:000000|FFFFFF)$/i.test(rawHex)) {
        out.color = 'THEME_' + themeM[1].toUpperCase();
      } else if (/^auto$/i.test(rawHex) || rawHex === '000000') {
        out.color = '';
      }
    }

    return out;
  }

  function mergeDocxRunFmts(baseFmt, overrideFmt) {
    if (!baseFmt) return overrideFmt ? { ...overrideFmt } : { b: false, i: false, u: false, hi: false, color: '' };
    if (!overrideFmt) return { ...baseFmt };
    return {
      b: !!(baseFmt.b || overrideFmt.b),
      i: !!(baseFmt.i || overrideFmt.i),
      u: !!(baseFmt.u || overrideFmt.u),
      hi: !!(baseFmt.hi || overrideFmt.hi),
      color: overrideFmt.color || baseFmt.color || ''
    };
  }

  function parseDocxStylesFmtMap(stylesXmlStr) {
    const src = String(stylesXmlStr || '');
    if (!src) return {};
    const rawMap = {};
    const matches = src.match(/<w:style\b[\s\S]*?<\/w:style>/gi) || [];
    for (const sXml of matches) {
      const idM = sXml.match(/<w:style\b[^>]*w:styleId=["']([^"']+)["']/i);
      if (!idM) continue;
      const basedOnM = sXml.match(/<w:basedOn\b[^>]*w:val=["']([^"']+)["']/i);
      const rPrM = sXml.match(/<w:rPr\b[^>]*>([\s\S]*?)<\/w:rPr>/i);
      rawMap[idM[1]] = {
        basedOn: basedOnM ? basedOnM[1] : null,
        rPrXml: rPrM ? rPrM[1] : ''
      };
    }
    const resolved = {};
    const resolveStyle = (sid, seen = new Set()) => {
      if (!sid || !rawMap[sid]) return { b: false, i: false, u: false, hi: false, color: '' };
      if (resolved[sid]) return resolved[sid];
      if (seen.has(sid)) return { b: false, i: false, u: false, hi: false, color: '' };
      seen.add(sid);
      const base = rawMap[sid].basedOn ? resolveStyle(rawMap[sid].basedOn, seen) : null;
      resolved[sid] = parseDocxRunFmt(rawMap[sid].rPrXml, base);
      return resolved[sid];
    };
    Object.keys(rawMap).forEach(sid => resolveStyle(sid));
    return resolved;
  }

  function isReddishHex(hex) {
    if (!hex) return false;
    if (hex === 'THEME_ACCENT2' || hex === 'THEME_ACCENT6') return true;
    if (!/^[0-9A-F]{6}$/.test(hex)) return false;
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    return r >= 135 && (r - g) >= 50 && (r - b) >= 50;
  }

  function findOptionSpansInLine(text) {
    const str = String(text || '');
    const results = [];
    const seenStarts = new Set();

    const startM = str.match(/^\s*(?:([*✔✓☑✅])|\[([xX✓*])\])?\s*([A-D])\s*[.:)](\s+|$)/);
    if (startM) {
      const sym = startM[1] || startM[2] || '';
      const symPos = sym ? str.indexOf(sym) : -1;
      const letterPos = str.indexOf(startM[3], symPos !== -1 ? symPos + 1 : 0);
      const sepPos = str.slice(letterPos + 1).search(/[.:)]/);
      const labelEnd = Math.min(str.length, letterPos + 1 + (sepPos !== -1 ? sepPos + 1 : 1));
      const bodyStart = Math.min(str.length, startM[0].length);
      results.push({
        hasStar: Boolean(sym),
        letter: startM[3],
        letterPos,
        labelEnd,
        bodyStart
      });
      seenStarts.add(letterPos);
    }

    // Horizontal separated options (tab or >=2 spaces)
    const horizRe = /(?:^|\t|\s{2,})(?:([*✔✓☑✅])|\[([xX✓*])\])?\s*([A-D])\s*[.:)](\s+|$)/g;
    let m;
    while ((m = horizRe.exec(str)) !== null) {
      const prefixGap = m[0].length - m[0].trimStart().length;
      const tokenStart = m.index + prefixGap;
      const sym = m[1] || m[2] || '';
      const symOffset = sym ? str.indexOf(sym, tokenStart) : -1;
      const letterPos = str.indexOf(m[3], symOffset !== -1 ? symOffset + 1 : tokenStart);
      if (letterPos !== -1 && !seenStarts.has(letterPos)) {
        seenStarts.add(letterPos);
        const sepRel = str.slice(letterPos + 1).search(/[.:)]/);
        results.push({
          hasStar: Boolean(sym),
          letter: m[3],
          letterPos,
          labelEnd: Math.min(str.length, letterPos + 1 + (sepRel !== -1 ? sepRel + 1 : 1)),
          bodyStart: Math.min(str.length, m.index + m[0].length)
        });
      }
    }

    // Single-space horizontal sequence starting with A. ... B. ... C. ... D.
    if (results.length === 1 && results[0].letter === 'A') {
      const singleSpRe = /\s(?:([*✔✓☑✅])|\[([xX✓*])\])?\s*([B-D])\s*[.:)](\s+|$)/g;
      while ((m = singleSpRe.exec(str)) !== null) {
        const sym = m[1] || m[2] || '';
        const letterPos = str.indexOf(m[3], m.index + 1);
        if (letterPos !== -1 && !seenStarts.has(letterPos)) {
          seenStarts.add(letterPos);
          const sepRel = str.slice(letterPos + 1).search(/[.:)]/);
          results.push({
            hasStar: Boolean(sym),
            letter: m[3],
            letterPos,
            labelEnd: Math.min(str.length, letterPos + 1 + (sepRel !== -1 ? sepRel + 1 : 1)),
            bodyStart: Math.min(str.length, m.index + m[0].length)
          });
        }
      }
    }

    results.sort((a, b) => a.letterPos - b.letterPos);
    for (let i = 0; i < results.length; i++) {
      results[i].endPos = (i + 1 < results.length) ? results[i + 1].letterPos : str.length;
    }
    return results;
  }

  function computeSpanFmtStats(lineText, chunks, span) {
    const textLen = String(lineText || '').length;
    if (!Array.isArray(chunks) || chunks.length === 0) {
      return { hasHi: false, anyHi: false, hasU: false, anyU: false, color: '', anyColor: '', hasBLabel: false, hasBBody: false, hasI: false };
    }
    const charFmts = new Array(textLen);
    let cursor = 0;
    for (const ch of chunks) {
      const t = String(ch.text || '');
      const f = ch.fmt || {};
      for (let i = 0; i < t.length && cursor < textLen; i++, cursor++) {
        charFmts[cursor] = f;
      }
    }

    let labelTotal = 0, labelB = 0, labelI = 0, labelU = 0, labelHi = 0;
    const labelColors = {};
    for (let i = span.letterPos; i < Math.min(textLen, span.labelEnd); i++) {
      if (/\s/.test(lineText[i])) continue;
      const f = charFmts[i];
      if (!f) continue;
      labelTotal++;
      if (f.b) labelB++;
      if (f.i) labelI++;
      if (f.u) labelU++;
      if (f.hi) labelHi++;
      if (f.color) labelColors[f.color] = (labelColors[f.color] || 0) + 1;
    }

    let bodyNonSpace = 0, bodyB = 0, bodyI = 0, bodyU = 0, bodyHi = 0;
    const bodyColors = {};
    for (let i = span.bodyStart; i < Math.min(textLen, span.endPos); i++) {
      if (/\s/.test(lineText[i])) continue;
      const f = charFmts[i];
      if (!f) continue;
      bodyNonSpace++;
      if (f.b) bodyB++;
      if (f.i) bodyI++;
      if (f.u) bodyU++;
      if (f.hi) bodyHi++;
      if (f.color) bodyColors[f.color] = (bodyColors[f.color] || 0) + 1;
    }

    const pickTopColor = (cmap, minRatio, total) => {
      let bestC = '', bestN = 0;
      for (const [c, n] of Object.entries(cmap)) {
        if (n > bestN) { bestN = n; bestC = c; }
      }
      return (bestC && total > 0 && bestN / total >= minRatio) ? bestC : '';
    };

    const allColors = { ...labelColors };
    Object.entries(bodyColors).forEach(([c, n]) => { allColors[c] = (allColors[c] || 0) + n; });
    const anyColor = pickTopColor(allColors, 0.01, Math.max(1, labelTotal + bodyNonSpace));

    const hasHi = labelHi > 0 || (bodyNonSpace > 0 && bodyHi / bodyNonSpace >= 0.3);
    const anyHi = (labelHi + bodyHi) > 0;
    const hasU = labelU > 0 || (bodyNonSpace > 0 && bodyU / bodyNonSpace >= 0.3);
    const anyU = (labelU + bodyU) > 0;
    const color = pickTopColor(labelColors, 0.45, labelTotal) || pickTopColor(bodyColors, 0.4, bodyNonSpace);
    const hasBLabel = labelB > 0;
    const hasBBody = bodyNonSpace >= 1 && (bodyB / bodyNonSpace) >= 0.55;
    const hasI = labelI > 0 || (bodyNonSpace >= 1 && (bodyI / bodyNonSpace) >= 0.55);
    return { hasHi, anyHi, hasU, anyU, color, anyColor, hasBLabel, hasBBody, hasI };
  }

  function resolveOptionGroupMark(group) {
    if (!group || group.length < 2) return null;
    if (group.some(item => item.hasStar)) return null;

    const hiItems = group.filter(it => it.fmt.hasHi);
    if (hiItems.length === 1) return hiItems[0];
    const anyHiItems = group.filter(it => it.fmt.anyHi);
    if (anyHiItems.length === 1) return anyHiItems[0];

    const uItems = group.filter(it => it.fmt.hasU);
    if (uItems.length === 1) return uItems[0];
    const anyUItems = group.filter(it => it.fmt.anyU);
    if (anyUItems.length === 1) return anyUItems[0];

    const pickByColorField = (field) => {
      const coloredItems = group.filter(it => !!it.fmt[field]);
      if (coloredItems.length === 1) return coloredItems[0];
      if (coloredItems.length >= 2) {
        const redItems = coloredItems.filter(it => isReddishHex(it.fmt[field]));
        if (redItems.length === 1) return redItems[0];
        const colorCounts = {};
        group.forEach(it => {
          const key = it.fmt[field] || 'DEFAULT';
          colorCounts[key] = (colorCounts[key] || 0) + 1;
        });
        const uniqueColorItem = coloredItems.filter(it => colorCounts[it.fmt[field]] === 1);
        if (uniqueColorItem.length === 1) return uniqueColorItem[0];
      }
      return null;
    };
    const colWinner = pickByColorField('color') || pickByColorField('anyColor');
    if (colWinner) return colWinner;

    const boldBodyItems = group.filter(it => it.fmt.hasBBody);
    if (boldBodyItems.length === 1 && group.filter(it => !it.fmt.hasBBody).length >= 1) {
      return boldBodyItems[0];
    }
    const allBoldLabel = group.every(it => it.fmt.hasBLabel);
    if (!allBoldLabel) {
      const boldLabelItems = group.filter(it => it.fmt.hasBLabel);
      if (boldLabelItems.length === 1) return boldLabelItems[0];
    }

    const italicItems = group.filter(it => it.fmt.hasI);
    if (italicItems.length === 1 && group.filter(it => !it.fmt.hasI).length >= 1) {
      return italicItems[0];
    }
    return null;
  }

  function annotateDocxOptionKeys(lineEntries) {
    const entries = Array.isArray(lineEntries) ? lineEntries : [];
    const lines = entries.map(e => (typeof e === 'string' ? e : String(e.text || '')));
    const marksByLine = new Map();

    let curGroup = [];
    let gapLines = 0;

    const flushGroup = () => {
      const winner = resolveOptionGroupMark(curGroup);
      if (winner) {
        if (!marksByLine.has(winner.lineIdx)) marksByLine.set(winner.lineIdx, []);
        marksByLine.get(winner.lineIdx).push(winner.letterPos);
      }
      curGroup = [];
      gapLines = 0;
    };

    const qStartLineRe = /^\s*(?:[*•+\-–—]+\s*)?(?:(?:Câu(?:\s*(?:số|hỏi))?|Bài(?:\s*tập)?|Question|Q|PHẦN|Phần)\s*(?:\d+|[IVX]+|\w)|\[(?:Câu|Bài)\s*\d+\]|\d{1,3}\s*[.):])/i;

    for (let li = 0; li < entries.length; li++) {
      const entry = entries[li];
      const text = lines[li];
      const trimmed = text.trim();
      if (!trimmed) {
        gapLines++;
        if (gapLines > 4) flushGroup();
        continue;
      }

      const spans = findOptionSpansInLine(text);
      if (spans.length === 0) {
        if (qStartLineRe.test(trimmed)) {
          flushGroup();
        } else if (curGroup.length > 0) {
          gapLines++;
          if (gapLines > 6) flushGroup();
        }
        continue;
      }

      gapLines = 0;
      const chunks = (entry && Array.isArray(entry.chunks)) ? entry.chunks : [];
      for (const sp of spans) {
        if (
          sp.letter === 'A' &&
          curGroup.length >= 2 &&
          curGroup.some(it => it.letter === 'A')
        ) {
          flushGroup();
        }
        curGroup.push({
          lineIdx: li,
          letter: sp.letter,
          letterPos: sp.letterPos,
          hasStar: sp.hasStar,
          fmt: computeSpanFmtStats(text, chunks, sp)
        });
      }
    }
    flushGroup();

    return lines.map((line, li) => {
      const positions = marksByLine.get(li);
      if (!positions || positions.length === 0) return line;
      const sorted = [...positions].sort((a, b) => b - a);
      let updated = line;
      for (const pos of sorted) {
        updated = updated.slice(0, pos) + '*' + updated.slice(pos);
      }
      return updated;
    });
  }

  const exported = {
    detectBatchLocal,
    solveMathAndSpreadsheet,
    diceSimilarity,
    foldVi,
    parseDocxRunFmt,
    mergeDocxRunFmts,
    parseDocxStylesFmtMap,
    annotateDocxOptionKeys
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
  if (root && typeof root === 'object') {
    root.AIAnswerDetector = exported;
  }
})(typeof window !== 'undefined' ? window : globalThis);
