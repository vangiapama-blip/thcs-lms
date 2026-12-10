// Database module for Junior High School LMS (Cấp THCS) - TH-THCS Ama Trang Lơng
// Handles mock database state persisted in LocalStorage

if (typeof localStorage === 'undefined') {
  const _mockStorage = {};
  globalThis.localStorage = {
    getItem: (k) => _mockStorage[k] || null,
    setItem: (k, v) => { _mockStorage[k] = String(v); },
    removeItem: (k) => { delete _mockStorage[k]; },
    clear: () => { Object.keys(_mockStorage).forEach(k => delete _mockStorage[k]); }
  };
}

/**
 * Helper dùng chung toàn hệ thống để chuẩn hóa khối/lớp và lọc danh sách học sinh thực tế.
 */
const LMSClassHelper = {
  extractGradeNum(val) {
    if (val === undefined || val === null) return '';
    const m = String(val).match(/[6-9]/);
    return m ? m[0] : '';
  },

  normalizeClassKey(val) {
    if (!val) return '';
    let s = (typeof val === 'string' ? val : (val.name || val.className || val.id || '')).toString().trim();
    s = s.replace(/^(?:lớp|lop|class)\s+/i, '').replace(/^cls_/i, '').trim().toLowerCase();
    return s;
  },

  cleanClassName(raw) {
    if (!raw) return '';
    let s = (typeof raw === 'string' ? raw : (raw.name || raw.className || raw.id || '')).toString().trim();
    s = s.replace(/^(?:lớp|lop|class)\s+/i, '').trim();
    if (/^cls_/i.test(s) && (!raw || typeof raw === 'string' || !raw.name)) {
      s = s.replace(/^cls_/i, '').toUpperCase();
    }
    if (!s || /^(all|none|null|undefined|-+|chưa\s*phân\s*công)$/i.test(s)) return '';
    return s;
  },

  formatClassDisplay(nameOrId) {
    const clean = this.cleanClassName(nameOrId);
    return clean ? ('Lớp ' + clean) : '';
  },

  collectClasses(database, gradeFilter = null, includeExtendedSources = true) {
    const targetDb = database || (typeof window !== 'undefined' && (window.db || window.lmsDb)) || (typeof db !== 'undefined' ? db : null);
    const classMap = new Map();

    const inferGrade = (raw, cName) => {
      if (raw && typeof raw === 'object' && raw.grade !== undefined && raw.grade !== null) {
        const gRaw = this.extractGradeNum(raw.grade);
        if (gRaw) return gRaw;
      }
      return this.extractGradeNum(cName);
    };

    const pushClass = (raw, explicitGrade = '') => {
      const cName = this.cleanClassName(raw);
      if (!cName) return;
      const key = this.normalizeClassKey(cName);
      if (!key) return;
      const rawId = (raw && typeof raw === 'object' && raw.id) ? String(raw.id).trim() : '';
      const rawName = (raw && typeof raw === 'object' && raw.name) ? String(raw.name).trim() : '';
      const g = this.extractGradeNum(explicitGrade) || inferGrade(raw, cName);
      const existing = classMap.get(key);
      if (!existing) {
        const aliases = [];
        [key, this.normalizeClassKey(rawId), this.normalizeClassKey(rawName), rawId.toLowerCase(), rawName.toLowerCase()].forEach(a => {
          if (a && !aliases.includes(a)) aliases.push(a);
        });
        classMap.set(key, {
          id: cName,
          name: cName,
          rawId: rawId || cName,
          normKey: key,
          aliases,
          grade: g,
          homeroomTeacher: (raw && typeof raw === 'object' && raw.homeroomTeacher) ? raw.homeroomTeacher : 'Chưa phân công'
        });
      } else {
        if (!existing.grade && g) existing.grade = g;
        [rawId, rawName, cName].forEach(a => {
          const k1 = this.normalizeClassKey(a);
          const k2 = String(a || '').trim().toLowerCase();
          if (k1 && !existing.aliases.includes(k1)) existing.aliases.push(k1);
          if (k2 && !existing.aliases.includes(k2)) existing.aliases.push(k2);
        });
        if ((!existing.homeroomTeacher || existing.homeroomTeacher === 'Chưa phân công') && raw && typeof raw === 'object' && raw.homeroomTeacher) {
          existing.homeroomTeacher = raw.homeroomTeacher;
        }
      }
    };

    if (targetDb) {
      try { if (targetDb.getClassesList) targetDb.getClassesList().forEach(c => pushClass(c)); } catch(e) {}
      try { if (targetDb.getClasses) targetDb.getClasses().forEach(c => pushClass(c)); } catch(e) {}
      try {
        if (targetDb.getStudents) {
          targetDb.getStudents().forEach(s => {
            if (!s) return;
            pushClass(s.classId || s.className || s.class, s.grade || '');
          });
        }
      } catch(e) {}
      try {
        if (targetDb.getTeachers) {
          targetDb.getTeachers().forEach(t => {
            if (!t) return;
            if (t.isHomeroom) pushClass(t.isHomeroom);
            if (Array.isArray(t.classes)) t.classes.forEach(c => pushClass(c));
          });
        }
      } catch(e) {}
      if (includeExtendedSources) {
        try { if (targetDb.getGradebook) targetDb.getGradebook().forEach(g => g && pushClass(g.classId)); } catch(e) {}
        try {
          if (targetDb.getExams) {
            targetDb.getExams().forEach(ex => {
              if (!ex) return;
              if (ex.classId) pushClass(ex.classId, ex.grade ? String(ex.grade) : '');
              if (Array.isArray(ex.classIds)) ex.classIds.forEach(c => pushClass(c, ex.grade ? String(ex.grade) : ''));
              if (Array.isArray(ex.targetClasses)) ex.targetClasses.forEach(c => pushClass(c, ex.grade ? String(ex.grade) : ''));
            });
          }
        } catch(e) {}
        try {
          if (targetDb.getAssignments) {
            targetDb.getAssignments().forEach(a => {
              if (!a) return;
              if (a.classId) pushClass(a.classId, a.grade ? String(a.grade) : '');
              if (Array.isArray(a.classIds)) a.classIds.forEach(c => pushClass(c, a.grade ? String(a.grade) : ''));
              if (Array.isArray(a.targetClasses)) a.targetClasses.forEach(c => pushClass(c, a.grade ? String(a.grade) : ''));
            });
          }
        } catch(e) {}
      }
    }

    const sorted = Array.from(classMap.values()).sort((a, b) => {
      const ga = parseInt(a.grade, 10) || 99;
      const gb = parseInt(b.grade, 10) || 99;
      if (ga !== gb) return ga - gb;
      return a.name.localeCompare(b.name, 'vi', { numeric: true });
    });

    const gFilter = (gradeFilter !== null && gradeFilter !== undefined && String(gradeFilter).trim() && String(gradeFilter) !== 'all')
      ? (this.extractGradeNum(gradeFilter) || String(gradeFilter).trim())
      : '';

    if (gFilter) {
      return sorted.filter(c => c.grade === gFilter || this.extractGradeNum(c.name) === gFilter);
    }
    return sorted;
  },

  matchesGrade(classObj, gradeVal) {
    const g = this.extractGradeNum(gradeVal);
    if (!g || gradeVal === 'all') return true;
    const cg = this.extractGradeNum((classObj && (classObj.grade || classObj.name || classObj.id)) || '');
    return cg === g;
  },

  resolveSelection(allClasses, preferredClassId = '', preferredGrade = '', strictGrade = false) {
    const list = Array.isArray(allClasses) ? allClasses : [];
    const prefKey = this.normalizeClassKey(preferredClassId);
    const prefGradeNum = this.extractGradeNum(preferredGrade);

    if (prefKey) {
      const match = list.find(c =>
        c.normKey === prefKey ||
        this.normalizeClassKey(c.id) === prefKey ||
        this.normalizeClassKey(c.name) === prefKey ||
        this.normalizeClassKey(c.rawId) === prefKey ||
        (Array.isArray(c.aliases) && c.aliases.includes(prefKey))
      );
      if (match && (!strictGrade || !prefGradeNum || this.matchesGrade(match, prefGradeNum))) {
        return {
          classId: match.id,
          grade: this.extractGradeNum(match.grade || match.name) || prefGradeNum || '6',
          classObj: match
        };
      }
    }

    if (prefGradeNum) {
      const inGrade = list.filter(c => this.matchesGrade(c, prefGradeNum));
      if (inGrade.length > 0) {
        return {
          classId: inGrade[0].id,
          grade: prefGradeNum,
          classObj: inGrade[0]
        };
      }
      if (strictGrade) {
        return { classId: '', grade: prefGradeNum, classObj: null };
      }
    }

    if (list.length > 0) {
      return {
        classId: list[0].id,
        grade: this.extractGradeNum(list[0].grade || list[0].name) || prefGradeNum || '6',
        classObj: list[0]
      };
    }

    return { classId: '', grade: prefGradeNum || '6', classObj: null };
  },

  getStudentsByClass(database, classId, prefGrade = '', knownClasses = null) {
    const targetDb = database || (typeof window !== 'undefined' && (window.db || window.lmsDb)) || (typeof db !== 'undefined' ? db : null);
    if (!targetDb || typeof targetDb.getStudents !== 'function') return [];
    const allStudents = targetDb.getStudents() || [];
    if (!classId) return [];

    const targetKey = this.normalizeClassKey(classId);
    const rawKey = String(classId).trim().toLowerCase();
    if (!targetKey && !rawKey) return [];

    const classes = Array.isArray(knownClasses) ? knownClasses : this.collectClasses(targetDb, null, false);
    const keysToMatch = new Set([targetKey, rawKey].filter(Boolean));
    const foundCls = classes.find(c =>
      c.normKey === targetKey ||
      this.normalizeClassKey(c.id) === targetKey ||
      this.normalizeClassKey(c.rawId) === targetKey ||
      (Array.isArray(c.aliases) && (c.aliases.includes(targetKey) || c.aliases.includes(rawKey)))
    );
    if (foundCls && Array.isArray(foundCls.aliases)) {
      foundCls.aliases.forEach(a => keysToMatch.add(a));
    }

    return allStudents.filter(s => {
      if (!s) return false;
      const candidates = [
        this.normalizeClassKey(s.classId),
        this.normalizeClassKey(s.className),
        this.normalizeClassKey(s.class),
        String(s.classId || '').trim().toLowerCase(),
        String(s.className || '').trim().toLowerCase()
      ].filter(Boolean);
      return candidates.some(k => keysToMatch.has(k));
    });
  }
};

if (typeof globalThis !== 'undefined') globalThis.LMSClassHelper = LMSClassHelper;
if (typeof window !== 'undefined') window.LMSClassHelper = LMSClassHelper;

function formatDateVN(dateInput) {
  if (!dateInput) return '---';
  let str = String(dateInput).trim();
  if (!str || str === 'null' || str === 'undefined') return '---';

  if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(str)) {
    const parts = str.split('/');
    const d = parts[0].padStart(2, '0');
    const m = parts[1].padStart(2, '0');
    const y = parts[2];
    return `${d}/${m}/${y}`;
  }

  const isoMatch = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    const y = isoMatch[1];
    const m = isoMatch[2].padStart(2, '0');
    const d = isoMatch[3].padStart(2, '0');
    return `${d}/${m}/${y}`;
  }

  try {
    const dObj = new Date(str);
    if (!isNaN(dObj.getTime())) {
      const d = String(dObj.getDate()).padStart(2, '0');
      const m = String(dObj.getMonth() + 1).padStart(2, '0');
      const y = dObj.getFullYear();
      return `${d}/${m}/${y}`;
    }
  } catch(e) {}

  return str;
}
if (typeof window !== 'undefined') {
  window.formatDateVN = formatDateVN;
}
if (typeof globalThis !== 'undefined') {
  globalThis.formatDateVN = formatDateVN;
}

function cleanQuestionText(text) {
  if (text === null || text === undefined) return '';
  return String(text)
    .replace(/^\s*\[[^\]]+\]\s*/i, '')
    .replace(/^\s*Câu\s*\d+\s*[\:\.\-]\s*/i, '')
    .trim();
}
if (typeof window !== 'undefined') {
  window.cleanQuestionText = cleanQuestionText;
}
if (typeof globalThis !== 'undefined') {
  globalThis.cleanQuestionText = cleanQuestionText;
}

function cleanChoiceText(text) {
  if (text === null || text === undefined) return '';
  return String(text).replace(/^(\s*[\(\[]?[A-Da-d0-9][\.\)\:\-\]\s]+)+/i, '').trim();
}
if (typeof window !== 'undefined') {
  window.cleanChoiceText = cleanChoiceText;
}
if (typeof globalThis !== 'undefined') {
  globalThis.cleanChoiceText = cleanChoiceText;
}

const DB_KEY = 'THCS_LMS_DATABASE_STATE_PRO_2026';
const SAFE_BACKUP_KEY = 'THCS_LMS_SAFE_BACKUP_2026';

const DEFAULT_SUBJECTS = [
  { id: 'toan', name: 'Toán học', icon: '📐' },
  { id: 'van', name: 'Ngữ văn', icon: '📖' },
  { id: 'anh', name: 'Tiếng Anh', icon: '🇬🇧' },
  { id: 'khtn', name: 'Khoa học Tự nhiên', icon: '🔬' },
  { id: 'lsdl', name: 'Lịch sử và Địa lý', icon: '🗺️' },
  { id: 'tin', name: 'Tin học', icon: '💻' },
  { id: 'gdcd', name: 'Giáo dục Công dân', icon: '⚖️' },
  { id: 'congnghe', name: 'Công nghệ', icon: '🛠️' },
  { id: 'nghethuat', name: 'Nghệ thuật (Âm nhạc / Mỹ thuật)', icon: '🎨' },
  { id: 'gdtc', name: 'Giáo dục Thể chất', icon: '⚽' },
  { id: 'hn_trainghiem', name: 'HĐ Trải nghiệm, Hướng nghiệp', icon: '🌟' }
];

const DEFAULT_TEACHERS = [];

const DEFAULT_STUDENTS = [];

const DEFAULT_CHAPTERS = [
  {
    "id": "tin_6_c1",
    "subjectId": "tin",
    "grade": 6,
    "title": "Chủ đề 1: Máy tính và cộng đồng"
  },
  {
    "id": "tin_6_c2",
    "subjectId": "tin",
    "grade": 6,
    "title": "Chủ đề 2: Mạng máy tính và Internet"
  },
  {
    "id": "tin_6_c3",
    "subjectId": "tin",
    "grade": 6,
    "title": "Chủ đề 3: Tổ chức lưu trữ, tìm kiếm và trao đổi thông tin"
  },
  {
    "id": "tin_6_c4",
    "subjectId": "tin",
    "grade": 6,
    "title": "Chủ đề 4: Đạo đức, pháp luật và văn hóa trong môi trường số"
  },
  {
    "id": "tin_6_c5",
    "subjectId": "tin",
    "grade": 6,
    "title": "Chủ đề 5: Ứng dụng tin học (Soạn thảo & Trình chiếu)"
  },
  {
    "id": "tin_6_c6",
    "subjectId": "tin",
    "grade": 6,
    "title": "Chủ đề 6: Giải quyết vấn đề với sự trợ giúp của máy tính"
  },
  {
    "id": "tin_7_c1",
    "subjectId": "tin",
    "grade": 7,
    "title": "Chủ đề 1: Máy tính và cộng đồng (Thiết bị vào - ra)"
  },
  {
    "id": "tin_7_c2",
    "subjectId": "tin",
    "grade": 7,
    "title": "Chủ đề 2: Tổ chức lưu trữ, tìm kiếm và trao đổi thông tin"
  },
  {
    "id": "tin_7_c4",
    "subjectId": "tin",
    "grade": 7,
    "title": "Chủ đề 4: Ứng dụng tin học (Bảng tính điện tử Excel)"
  },
  {
    "id": "tin_7_c5",
    "subjectId": "tin",
    "grade": 7,
    "title": "Chủ đề 5: Giải quyết vấn đề với sự trợ giúp của máy tính (Thuật toán)"
  },
  {
    "id": "tin_8_c1",
    "subjectId": "tin",
    "grade": 8,
    "title": "Chủ đề 1: Máy tính và cộng đồng (Lịch sử máy tính)"
  },
  {
    "id": "tin_8_c4",
    "subjectId": "tin",
    "grade": 8,
    "title": "Chủ đề 4: Khai thác bảng tính nâng cao"
  },
  {
    "id": "tin_8_c5",
    "subjectId": "tin",
    "grade": 8,
    "title": "Chủ đề 5: Giải quyết vấn đề với sự trợ giúp của máy tính (Lập trình trực quan)"
  },
  {
    "id": "tin_9_c1",
    "subjectId": "tin",
    "grade": 9,
    "title": "Chủ đề 1: Máy tính và cộng đồng"
  },
  {
    "id": "tin_9_c2",
    "subjectId": "tin",
    "grade": 9,
    "title": "Chủ đề 2: Tổ chức lưu trữ, tìm kiếm và trao đổi thông tin"
  },
  {
    "id": "tin_9_c3",
    "subjectId": "tin",
    "grade": 9,
    "title": "Chủ đề 3: Đạo đức, pháp luật và văn hóa trong môi trường số"
  },
  {
    "id": "tin_9_c4",
    "subjectId": "tin",
    "grade": 9,
    "title": "Chủ đề 4: Ứng dụng tin học"
  },
  {
    "id": "tin_9_c5",
    "subjectId": "tin",
    "grade": 9,
    "title": "Chủ đề 5: Hướng nghiệp với tin học"
  },
  {
    "id": "toan_6_c1",
    "subjectId": "toan",
    "grade": 6,
    "title": "Chương I: Tập hợp các số tự nhiên"
  },
  {
    "id": "toan_6_c2",
    "subjectId": "toan",
    "grade": 6,
    "title": "Chương II: Tính chia hết trong tập hợp các số tự nhiên"
  },
  {
    "id": "toan_6_c3",
    "subjectId": "toan",
    "grade": 6,
    "title": "Chương III: Số nguyên (Z)"
  },
  {
    "id": "toan_6_c4",
    "subjectId": "toan",
    "grade": 6,
    "title": "Chương IV: Một số hình phẳng trong thực tiễn"
  },
  {
    "id": "toan_6_c5",
    "subjectId": "toan",
    "grade": 6,
    "title": "Chương V: Tính đối xứng của hình phẳng trong tự nhiên"
  },
  {
    "id": "toan_6_c6",
    "subjectId": "toan",
    "grade": 6,
    "title": "Chương VI: Phân số & Số thập phân"
  },
  {
    "id": "toan_7_c1",
    "subjectId": "toan",
    "grade": 7,
    "title": "Chương I: Số hữu tỉ (Q)"
  },
  {
    "id": "toan_7_c2",
    "subjectId": "toan",
    "grade": 7,
    "title": "Chương II: Số thực (R) & Căn bậc hai số học"
  },
  {
    "id": "toan_7_c3",
    "subjectId": "toan",
    "grade": 7,
    "title": "Chương III: Góc và đường thẳng song song"
  },
  {
    "id": "toan_7_c4",
    "subjectId": "toan",
    "grade": 7,
    "title": "Chương IV: Tam giác bằng nhau & Định lí Py-ta-go"
  },
  {
    "id": "toan_7_c6",
    "subjectId": "toan",
    "grade": 7,
    "title": "Chương VI: Tỉ lệ thức và Đại lượng tỉ lệ"
  },
  {
    "id": "toan_7_c7",
    "subjectId": "toan",
    "grade": 7,
    "title": "Chương VII: Biểu thức đại số và Đa thức một biến"
  },
  {
    "id": "toan_8_c1",
    "subjectId": "toan",
    "grade": 8,
    "title": "Chương I: Đa thức nhiều biến"
  },
  {
    "id": "toan_8_c2",
    "subjectId": "toan",
    "grade": 8,
    "title": "Chương II: Hằng đẳng thức đáng nhớ & Phân tích đa thức"
  },
  {
    "id": "toan_8_c3",
    "subjectId": "toan",
    "grade": 8,
    "title": "Chương III: Tứ giác (Hình thang, HBH, HCN, Thoi, Vuông)"
  },
  {
    "id": "toan_8_c4",
    "subjectId": "toan",
    "grade": 8,
    "title": "Chương IV: Định lí Thalès trong tam giác"
  },
  {
    "id": "toan_8_c6",
    "subjectId": "toan",
    "grade": 8,
    "title": "Chương VI: Phân thức đại số"
  },
  {
    "id": "toan_8_c7",
    "subjectId": "toan",
    "grade": 8,
    "title": "Chương VII: Phương trình bậc nhất & Hàm số bậc nhất"
  },
  {
    "id": "toan_9_c1",
    "subjectId": "toan",
    "grade": 9,
    "title": "Chương I: Phương trình và Hệ phương trình bậc nhất hai ẩn"
  },
  {
    "id": "toan_9_c3",
    "subjectId": "toan",
    "grade": 9,
    "title": "Chương III: Căn bậc hai & Căn bậc ba"
  },
  {
    "id": "toan_9_c4",
    "subjectId": "toan",
    "grade": 9,
    "title": "Chương IV: Hệ thức lượng trong tam giác vuông & Tỉ số lượng giác"
  },
  {
    "id": "toan_9_c5",
    "subjectId": "toan",
    "grade": 9,
    "title": "Chương V: Đường tròn & Góc với đường tròn"
  },
  {
    "id": "toan_9_c6",
    "subjectId": "toan",
    "grade": 9,
    "title": "Chương VI: Hàm số y = ax² & Phương trình bậc hai (Vi-ét)"
  },
  {
    "id": "van_6_c1",
    "subjectId": "van",
    "grade": 6,
    "title": "Bài 1: Tôi và các bạn (Truyện đồng thoại)"
  },
  {
    "id": "van_6_c2",
    "subjectId": "van",
    "grade": 6,
    "title": "Bài 2: Gõ cửa trái tim (Thơ)"
  },
  {
    "id": "van_6_c3",
    "subjectId": "van",
    "grade": 6,
    "title": "Bài 3: Yêu thương và chia sẻ (Truyện cổ tích & truyện ngắn)"
  },
  {
    "id": "van_6_c4",
    "subjectId": "van",
    "grade": 6,
    "title": "Bài 4: Quê hương yêu dấu (Thơ lục bát)"
  },
  {
    "id": "van_6_c5",
    "subjectId": "van",
    "grade": 6,
    "title": "Bài 5: Những nẻo đường xứ sở (Văn bản kí)"
  },
  {
    "id": "van_7_c1",
    "subjectId": "van",
    "grade": 7,
    "title": "Bài 1: Bầu trời tuổi thơ (Truyện ngắn)"
  },
  {
    "id": "van_7_c2",
    "subjectId": "van",
    "grade": 7,
    "title": "Bài 2: Khúc nhạc tâm hồn (Thơ bốn chữ, năm chữ)"
  },
  {
    "id": "van_7_c3",
    "subjectId": "van",
    "grade": 7,
    "title": "Bài 3: Cội nguồn yêu thương (Nghị luận xã hội & Tản văn)"
  },
  {
    "id": "van_8_c1",
    "subjectId": "van",
    "grade": 8,
    "title": "Bài 1: Câu chuyện của lịch sử (Truyện lịch sử)"
  },
  {
    "id": "van_8_c2",
    "subjectId": "van",
    "grade": 8,
    "title": "Bài 2: Vẻ đẹp cổ điển (Thơ Đường luật)"
  },
  {
    "id": "van_8_c3",
    "subjectId": "van",
    "grade": 8,
    "title": "Bài 3: Lời sông núi (Văn bản nghị luận trung đại)"
  },
  {
    "id": "van_9_c1",
    "subjectId": "van",
    "grade": 9,
    "title": "Bài 1: Thế giới kì ảo (Truyện truyền kì)"
  },
  {
    "id": "van_9_c2",
    "subjectId": "van",
    "grade": 9,
    "title": "Bài 2: Khát vọng cống hiến (Thơ và truyện hiện đại)"
  },
  {
    "id": "anh_6_c1",
    "subjectId": "anh",
    "grade": 6,
    "title": "Unit 1: My New School"
  },
  {
    "id": "anh_6_c2",
    "subjectId": "anh",
    "grade": 6,
    "title": "Unit 2: My House"
  },
  {
    "id": "anh_6_c3",
    "subjectId": "anh",
    "grade": 6,
    "title": "Unit 3: My Friends"
  },
  {
    "id": "anh_6_c4",
    "subjectId": "anh",
    "grade": 6,
    "title": "Unit 4: My Neighbourhood"
  },
  {
    "id": "anh_7_c1",
    "subjectId": "anh",
    "grade": 7,
    "title": "Unit 1: Hobbies"
  },
  {
    "id": "anh_7_c2",
    "subjectId": "anh",
    "grade": 7,
    "title": "Unit 2: Healthy Living"
  },
  {
    "id": "anh_7_c3",
    "subjectId": "anh",
    "grade": 7,
    "title": "Unit 3: Community Service"
  },
  {
    "id": "anh_8_c1",
    "subjectId": "anh",
    "grade": 8,
    "title": "Unit 1: Leisure Time"
  },
  {
    "id": "anh_8_c2",
    "subjectId": "anh",
    "grade": 8,
    "title": "Unit 2: Life in the Countryside"
  },
  {
    "id": "anh_9_c1",
    "subjectId": "anh",
    "grade": 9,
    "title": "Unit 1: Local Community"
  },
  {
    "id": "anh_9_c2",
    "subjectId": "anh",
    "grade": 9,
    "title": "Unit 2: City Life"
  },
  {
    "id": "khtn_6_c1",
    "subjectId": "khtn",
    "grade": 6,
    "title": "Chủ đề 1: Các phép đo (Độ dài, khối lượng, thời gian, nhiệt độ)"
  },
  {
    "id": "khtn_6_c2",
    "subjectId": "khtn",
    "grade": 6,
    "title": "Chủ đề 2: Các thể của chất và Sự chuyển thể"
  },
  {
    "id": "khtn_6_c3",
    "subjectId": "khtn",
    "grade": 6,
    "title": "Chủ đề 3: Tế bào - Đơn vị cơ bản của sự sống"
  },
  {
    "id": "khtn_6_c4",
    "subjectId": "khtn",
    "grade": 6,
    "title": "Chủ đề 4: Lực và Chuyển động"
  },
  {
    "id": "khtn_7_c1",
    "subjectId": "khtn",
    "grade": 7,
    "title": "Chủ đề 1: Nguyên tử - Nguyên tố hóa học & Bảng tuần hoàn"
  },
  {
    "id": "khtn_7_c2",
    "subjectId": "khtn",
    "grade": 7,
    "title": "Chủ đề 2: Tốc độ chuyển động (v = s/t)"
  },
  {
    "id": "khtn_7_c3",
    "subjectId": "khtn",
    "grade": 7,
    "title": "Chủ đề 3: Âm thanh & Ánh sáng (Phản xạ ánh sáng)"
  },
  {
    "id": "khtn_7_c4",
    "subjectId": "khtn",
    "grade": 7,
    "title": "Chủ đề 4: Trao đổi chất và chuyển hóa năng lượng (Quang hợp)"
  },
  {
    "id": "khtn_8_c1",
    "subjectId": "khtn",
    "grade": 8,
    "title": "Chủ đề 1: Phản ứng hóa học & Định luật bảo toàn khối lượng"
  },
  {
    "id": "khtn_8_c2",
    "subjectId": "khtn",
    "grade": 8,
    "title": "Chủ đề 2: Khối lượng riêng, Áp suất và Lực đẩy Ác-si-mét"
  },
  {
    "id": "khtn_8_c3",
    "subjectId": "khtn",
    "grade": 8,
    "title": "Chủ đề 3: Tác dụng của dòng điện & Định luật Ôm"
  },
  {
    "id": "khtn_9_c1",
    "subjectId": "khtn",
    "grade": 9,
    "title": "Chủ đề 1: Hóa học hữu cơ (Hiđrocacbon Metan, Etilen)"
  },
  {
    "id": "khtn_9_c2",
    "subjectId": "khtn",
    "grade": 9,
    "title": "Chủ đề 2: Di truyền học Men-đen & Cấu trúc ADN"
  },
  {
    "id": "lsdl_6_c1",
    "subjectId": "lsdl",
    "grade": 6,
    "title": "Chủ đề 1: Nguồn gốc loài người & Xã hội nguyên thủy"
  },
  {
    "id": "lsdl_6_c2",
    "subjectId": "lsdl",
    "grade": 6,
    "title": "Chủ đề 2: Các quốc gia cổ đại & Nước Văn Lang - Âu Lạc"
  },
  {
    "id": "lsdl_6_c3",
    "subjectId": "lsdl",
    "grade": 6,
    "title": "Chủ đề 3: Trái Đất - Hành tinh của Hệ Mặt Trời"
  },
  {
    "id": "lsdl_7_c1",
    "subjectId": "lsdl",
    "grade": 7,
    "title": "Chủ đề 1: Tây Âu thời Trung đại"
  },
  {
    "id": "lsdl_7_c2",
    "subjectId": "lsdl",
    "grade": 7,
    "title": "Chủ đề 2: Đại Việt thời Lý - Trần"
  },
  {
    "id": "lsdl_8_c1",
    "subjectId": "lsdl",
    "grade": 8,
    "title": "Chủ đề 1: Cách mạng tư sản và sự phát triển của chủ nghĩa tư bản"
  },
  {
    "id": "lsdl_8_c2",
    "subjectId": "lsdl",
    "grade": 8,
    "title": "Chủ đề 2: Phong trào Tây Sơn & Thống nhất đất nước"
  },
  {
    "id": "lsdl_9_c1",
    "subjectId": "lsdl",
    "grade": 9,
    "title": "Chủ đề 1: Thế giới từ sau năm 1945 đến nay"
  },
  {
    "id": "lsdl_9_c2",
    "subjectId": "lsdl",
    "grade": 9,
    "title": "Chủ đề 2: Việt Nam trong thời kì kháng chiến chống Pháp và Mĩ"
  },
  {
    "id": "gdcd_6_c1",
    "subjectId": "gdcd",
    "grade": 6,
    "title": "Chủ đề 1: Tự hào về truyền thống gia đình, dòng họ"
  },
  {
    "id": "gdcd_6_c2",
    "subjectId": "gdcd",
    "grade": 6,
    "title": "Chủ đề 2: Yêu thương con người & Siêng năng, kiên trì"
  },
  {
    "id": "gdcd_7_c1",
    "subjectId": "gdcd",
    "grade": 7,
    "title": "Chủ đề 1: Tự hào về truyền thống quê hương"
  },
  {
    "id": "gdcd_7_c2",
    "subjectId": "gdcd",
    "grade": 7,
    "title": "Chủ đề 2: Bảo tồn di sản văn hóa"
  },
  {
    "id": "gdcd_8_c1",
    "subjectId": "gdcd",
    "grade": 8,
    "title": "Chủ đề 1: Tự hào về truyền thống dân tộc Việt Nam"
  },
  {
    "id": "gdcd_8_c2",
    "subjectId": "gdcd",
    "grade": 8,
    "title": "Chủ đề 2: Phòng, chống bạo lực học đường"
  },
  {
    "id": "gdcd_9_c1",
    "subjectId": "gdcd",
    "grade": 9,
    "title": "Chủ đề 1: Sống có lý tưởng & Trách nhiệm của thanh niên"
  },
  {
    "id": "gdcd_9_c2",
    "subjectId": "gdcd",
    "grade": 9,
    "title": "Chủ đề 2: Bảo vệ hòa bình và Hợp tác quốc tế"
  },
  {
    "id": "congnghe_6_c1",
    "subjectId": "congnghe",
    "grade": 6,
    "title": "Chương 1: Nhà ở & Ngôi nhà thông minh"
  },
  {
    "id": "congnghe_6_c2",
    "subjectId": "congnghe",
    "grade": 6,
    "title": "Chương 2: Bảo quản và chế biến thực phẩm"
  },
  {
    "id": "congnghe_7_c1",
    "subjectId": "congnghe",
    "grade": 7,
    "title": "Chương 1: Trồng trọt và Bảo vệ cây trồng"
  },
  {
    "id": "congnghe_7_c2",
    "subjectId": "congnghe",
    "grade": 7,
    "title": "Chương 2: Chăn nuôi và Thủy sản"
  },
  {
    "id": "congnghe_8_c1",
    "subjectId": "congnghe",
    "grade": 8,
    "title": "Chương 1: Vẽ kĩ thuật cơ bản"
  },
  {
    "id": "congnghe_8_c2",
    "subjectId": "congnghe",
    "grade": 8,
    "title": "Chương 2: Cơ khí và Gia công cơ khí"
  },
  {
    "id": "congnghe_9_c1",
    "subjectId": "congnghe",
    "grade": 9,
    "title": "Chương 1: Mạng điện trong nhà & An toàn điện"
  },
  {
    "id": "congnghe_9_c2",
    "subjectId": "congnghe",
    "grade": 9,
    "title": "Chương 2: Định hướng nghề nghiệp công nghệ"
  }
];

const DEFAULT_LESSONS = [
  {
    "id": "tin_6_b1",
    "chapterId": "tin_6_c1",
    "subjectId": "tin",
    "grade": 6,
    "title": "Bài 1: Thông tin và dữ liệu (Thông tin, Dữ liệu, Vật mang tin)"
  },
  {
    "id": "tin_6_b2",
    "chapterId": "tin_6_c1",
    "subjectId": "tin",
    "grade": 6,
    "title": "Bài 2: Lưu trữ và trao đổi thông tin (Bit, Byte, KB, MB, GB, TB)"
  },
  {
    "id": "tin_6_b3",
    "chapterId": "tin_6_c1",
    "subjectId": "tin",
    "grade": 6,
    "title": "Bài 3: Máy tính trong hoạt động thông tin (Thiết bị vào - ra, CPU, RAM)"
  },
  {
    "id": "tin_6_b4",
    "chapterId": "tin_6_c2",
    "subjectId": "tin",
    "grade": 6,
    "title": "Bài 4: Mạng máy tính (Khái niệm mạng, Dây cáp, Switch, Wi-Fi Router)"
  },
  {
    "id": "tin_6_b5",
    "chapterId": "tin_6_c2",
    "subjectId": "tin",
    "grade": 6,
    "title": "Bài 5: Internet (World Wide Web, Trình duyệt web, Tìm kiếm)"
  },
  {
    "id": "tin_6_b6",
    "chapterId": "tin_6_c3",
    "subjectId": "tin",
    "grade": 6,
    "title": "Bài 6: Thư điện tử (Email) (Địa chỉ email, Gửi nhận thư điện tử)"
  },
  {
    "id": "tin_6_b7",
    "chapterId": "tin_6_c3",
    "subjectId": "tin",
    "grade": 6,
    "title": "Bài 7: Tìm kiếm thông tin trên Internet (Từ khóa tìm kiếm)"
  },
  {
    "id": "tin_6_b8",
    "chapterId": "tin_6_c4",
    "subjectId": "tin",
    "grade": 6,
    "title": "Bài 8: An toàn thông tin và văn hóa ứng xử trên mạng (Mật khẩu mạnh, Bản quyền)"
  },
  {
    "id": "tin_6_b9",
    "chapterId": "tin_6_c5",
    "subjectId": "tin",
    "grade": 6,
    "title": "Bài 9: Soạn thảo văn bản cơ bản (Định dạng ký tự, đoạn văn, hình ảnh)"
  },
  {
    "id": "tin_6_b10",
    "chapterId": "tin_6_c5",
    "subjectId": "tin",
    "grade": 6,
    "title": "Bài 10: Sơ đồ tư duy và Trình chiếu cơ bản"
  },
  {
    "id": "tin_6_b11",
    "chapterId": "tin_6_c6",
    "subjectId": "tin",
    "grade": 6,
    "title": "Bài 11: Thuật toán và mô tả thuật toán (Sơ đồ khối: Elip, Chữ nhật, Thoi)"
  },
  {
    "id": "tin_7_b1",
    "chapterId": "tin_7_c1",
    "subjectId": "tin",
    "grade": 7,
    "title": "Bài 1: Thiết bị vào và thiết bị ra (Bàn phím, chuột, màn hình, máy in)"
  },
  {
    "id": "tin_7_b2",
    "chapterId": "tin_7_c1",
    "subjectId": "tin",
    "grade": 7,
    "title": "Bài 2: Phần mềm ứng dụng và hệ điều hành (Windows, Android, iOS)"
  },
  {
    "id": "tin_7_b3",
    "chapterId": "tin_7_c2",
    "subjectId": "tin",
    "grade": 7,
    "title": "Bài 3: Quản lý dữ liệu trong máy tính (Tệp tin và thư mục)"
  },
  {
    "id": "tin_7_b4",
    "chapterId": "tin_7_c2",
    "subjectId": "tin",
    "grade": 7,
    "title": "Bài 4: Mạng xã hội và giao tiếp trên Internet"
  },
  {
    "id": "tin_7_b5",
    "chapterId": "tin_7_c4",
    "subjectId": "tin",
    "grade": 7,
    "title": "Bài 5: Làm quen với bảng tính điện tử (Ô tính, hàng, cột)"
  },
  {
    "id": "tin_7_b6",
    "chapterId": "tin_7_c4",
    "subjectId": "tin",
    "grade": 7,
    "title": "Bài 6: Các hàm cơ bản trong bảng tính (SUM, AVERAGE, MIN, MAX, COUNT)"
  },
  {
    "id": "tin_7_b7",
    "chapterId": "tin_7_c4",
    "subjectId": "tin",
    "grade": 7,
    "title": "Bài 7: Trình bày và định dạng bảng tính"
  },
  {
    "id": "tin_7_b8",
    "chapterId": "tin_7_c4",
    "subjectId": "tin",
    "grade": 7,
    "title": "Bài 8: Tạo biểu đồ trong bảng tính (Biểu đồ cột, hình quạt tròn)"
  },
  {
    "id": "tin_7_b9",
    "chapterId": "tin_7_c5",
    "subjectId": "tin",
    "grade": 7,
    "title": "Bài 9: Thuật toán tìm kiếm tuần tự (Linear Search)"
  },
  {
    "id": "tin_7_b10",
    "chapterId": "tin_7_c5",
    "subjectId": "tin",
    "grade": 7,
    "title": "Bài 10: Thuật toán tìm kiếm nhị phân (Binary Search)"
  },
  {
    "id": "tin_7_b11",
    "chapterId": "tin_7_c5",
    "subjectId": "tin",
    "grade": 7,
    "title": "Bài 11: Thuật toán sắp xếp nổi bọt (Bubble Sort)"
  },
  {
    "id": "tin_8_b1",
    "chapterId": "tin_8_c1",
    "subjectId": "tin",
    "grade": 8,
    "title": "Bài 1: Lịch sử phát triển máy tính (Các thế hệ máy tính)"
  },
  {
    "id": "tin_8_b2",
    "chapterId": "tin_8_c1",
    "subjectId": "tin",
    "grade": 8,
    "title": "Bài 2: Thông tin trong môi trường số & Đạo đức, bản quyền"
  },
  {
    "id": "tin_8_b3",
    "chapterId": "tin_8_c4",
    "subjectId": "tin",
    "grade": 8,
    "title": "Bài 3: Hàm điều kiện IF và Lọc dữ liệu Filter trong Excel"
  },
  {
    "id": "tin_8_b4",
    "chapterId": "tin_8_c4",
    "subjectId": "tin",
    "grade": 8,
    "title": "Bài 4: Trình bày và liên kết dữ liệu Hyperlink"
  },
  {
    "id": "tin_8_b5",
    "chapterId": "tin_8_c5",
    "subjectId": "tin",
    "grade": 8,
    "title": "Bài 5: Biến và kiểu dữ liệu trong lập trình trực quan"
  },
  {
    "id": "tin_8_b6",
    "chapterId": "tin_8_c5",
    "subjectId": "tin",
    "grade": 8,
    "title": "Bài 6: Cấu trúc rẽ nhánh trong lập trình (IF, IF-ELSE)"
  },
  {
    "id": "tin_8_b7",
    "chapterId": "tin_8_c5",
    "subjectId": "tin",
    "grade": 8,
    "title": "Bài 7: Cấu trúc lặp trong lập trình (FOR, WHILE)"
  },
  {
    "id": "tin_9_b1",
    "chapterId": "tin_9_c1",
    "subjectId": "tin",
    "grade": 9,
    "title": "Bài 1: Thế giới kĩ thuật số"
  },
  {
    "id": "tin_9_b2",
    "chapterId": "tin_9_c1",
    "subjectId": "tin",
    "grade": 9,
    "title": "Bài 2: Thông tin trong giải quyết vấn đề"
  },
  {
    "id": "tin_9_b3",
    "chapterId": "tin_9_c1",
    "subjectId": "tin",
    "grade": 9,
    "title": "Bài 3: Thực hành: Đánh giá chất lượng thông tin"
  },
  {
    "id": "tin_9_b4",
    "chapterId": "tin_9_c1",
    "subjectId": "tin",
    "grade": 9,
    "title": "Bài 4: Một số vấn đề pháp lí về sử dụng dịch vụ Internet"
  },
  {
    "id": "tin_9_b5",
    "chapterId": "tin_9_c2",
    "subjectId": "tin",
    "grade": 9,
    "title": "Bài 5: Tìm hiểu phần mềm mô phỏng"
  },
  {
    "id": "tin_9_b6",
    "chapterId": "tin_9_c2",
    "subjectId": "tin",
    "grade": 9,
    "title": "Bài 6: Thực hành phần mềm mô phỏng"
  },
  {
    "id": "tin_9_b7",
    "chapterId": "tin_9_c3",
    "subjectId": "tin",
    "grade": 9,
    "title": "Bài 7: Trình bày thông tin trong trao đổi và hợp tác"
  },
  {
    "id": "tin_9_b8",
    "chapterId": "tin_9_c3",
    "subjectId": "tin",
    "grade": 9,
    "title": "Bài 8: Thực hành sử dụng công cụ trực quan"
  },
  {
    "id": "tin_9_b9",
    "chapterId": "tin_9_c4",
    "subjectId": "tin",
    "grade": 9,
    "title": "Bài 9: Sử dụng công cụ xác thực dữ liệu"
  },
  {
    "id": "tin_9_b10",
    "chapterId": "tin_9_c4",
    "subjectId": "tin",
    "grade": 9,
    "title": "Bài 10: Sử dụng hàm COUNTIF"
  },
  {
    "id": "tin_9_b11",
    "chapterId": "tin_9_c4",
    "subjectId": "tin",
    "grade": 9,
    "title": "Bài 11: Dịch vụ lưu trữ đám mây"
  },
  {
    "id": "tin_9_b12",
    "chapterId": "tin_9_c4",
    "subjectId": "tin",
    "grade": 9,
    "title": "Bài 12: Đạo đức trong môi trường số"
  },
  {
    "id": "tin_9_b13",
    "chapterId": "tin_9_c4",
    "subjectId": "tin",
    "grade": 9,
    "title": "Bài 13: Lập trình với ngôn ngữ Python"
  },
  {
    "id": "tin_9_b14",
    "chapterId": "tin_9_c4",
    "subjectId": "tin",
    "grade": 9,
    "title": "Bài 14: Cấu trúc điều khiển và kiểu dữ liệu mảng"
  },
  {
    "id": "tin_9_b15",
    "chapterId": "tin_9_c5",
    "subjectId": "tin",
    "grade": 9,
    "title": "Bài 15: Nghề nghiệp trong lĩnh vực công nghệ thông tin"
  },
  {
    "id": "tin_9_b16",
    "chapterId": "tin_9_c5",
    "subjectId": "tin",
    "grade": 9,
    "title": "Bài 16: Dự án nghề nghiệp số"
  },
  {
    "id": "toan_6_b1",
    "chapterId": "toan_6_c1",
    "subjectId": "toan",
    "grade": 6,
    "title": "Bài 1: Tập hợp các số tự nhiên & Thứ tự thực hiện phép tính"
  },
  {
    "id": "toan_6_b2",
    "chapterId": "toan_6_c1",
    "subjectId": "toan",
    "grade": 6,
    "title": "Bài 2: Lũy thừa với số mũ tự nhiên"
  },
  {
    "id": "toan_6_b3",
    "chapterId": "toan_6_c1",
    "subjectId": "toan",
    "grade": 6,
    "title": "Bài 3: Dấu hiệu chia hết cho 2, 5, 3, 9"
  },
  {
    "id": "toan_6_b4",
    "chapterId": "toan_6_c2",
    "subjectId": "toan",
    "grade": 6,
    "title": "Bài 4: Ước và Bội, Số nguyên tố"
  },
  {
    "id": "toan_6_b5",
    "chapterId": "toan_6_c2",
    "subjectId": "toan",
    "grade": 6,
    "title": "Bài 5: Ước chung lớn nhất & Bội chung nhỏ nhất"
  },
  {
    "id": "toan_6_b6",
    "chapterId": "toan_6_c3",
    "subjectId": "toan",
    "grade": 6,
    "title": "Bài 6: Số nguyên âm & Tập hợp các số nguyên Z"
  },
  {
    "id": "toan_6_b7",
    "chapterId": "toan_6_c3",
    "subjectId": "toan",
    "grade": 6,
    "title": "Bài 7: Phép cộng, trừ, nhân hai số nguyên"
  },
  {
    "id": "toan_6_b8",
    "chapterId": "toan_6_c3",
    "subjectId": "toan",
    "grade": 6,
    "title": "Bài 8: Quy tắc dấu ngoặc và Chuyển vế"
  },
  {
    "id": "toan_6_b9",
    "chapterId": "toan_6_c4",
    "subjectId": "toan",
    "grade": 6,
    "title": "Bài 9: Tam giác đều, hình vuông, lục giác đều"
  },
  {
    "id": "toan_6_b10",
    "chapterId": "toan_6_c4",
    "subjectId": "toan",
    "grade": 6,
    "title": "Bài 10: Hình chữ nhật, hình thoi, hình bình hành, hình thang cân"
  },
  {
    "id": "toan_6_b11",
    "chapterId": "toan_6_c4",
    "subjectId": "toan",
    "grade": 6,
    "title": "Bài 11: Chu vi và diện tích các hình phẳng trong thực tế"
  },
  {
    "id": "toan_6_b12",
    "chapterId": "toan_6_c5",
    "subjectId": "toan",
    "grade": 6,
    "title": "Bài 12: Trục đối xứng và Tâm đối xứng"
  },
  {
    "id": "toan_6_b13",
    "chapterId": "toan_6_c6",
    "subjectId": "toan",
    "grade": 6,
    "title": "Bài 13: Phân số bằng nhau, Rút gọn phân số"
  },
  {
    "id": "toan_6_b14",
    "chapterId": "toan_6_c6",
    "subjectId": "toan",
    "grade": 6,
    "title": "Bài 14: Các phép tính với phân số và số thập phân"
  },
  {
    "id": "toan_7_b1",
    "chapterId": "toan_7_c1",
    "subjectId": "toan",
    "grade": 7,
    "title": "Bài 1: Tập hợp các số hữu tỉ và Phép tính số hữu tỉ Q"
  },
  {
    "id": "toan_7_b2",
    "chapterId": "toan_7_c1",
    "subjectId": "toan",
    "grade": 7,
    "title": "Bài 2: Lũy thừa với số mũ tự nhiên của số hữu tỉ"
  },
  {
    "id": "toan_7_b3",
    "chapterId": "toan_7_c2",
    "subjectId": "toan",
    "grade": 7,
    "title": "Bài 3: Số vô tỉ và Căn bậc hai số học"
  },
  {
    "id": "toan_7_b4",
    "chapterId": "toan_7_c2",
    "subjectId": "toan",
    "grade": 7,
    "title": "Bài 4: Tập hợp số thực R và Làm tròn số"
  },
  {
    "id": "toan_7_b5",
    "chapterId": "toan_7_c3",
    "subjectId": "toan",
    "grade": 7,
    "title": "Bài 5: Góc kề bù, đối đỉnh, so le trong, đồng vị"
  },
  {
    "id": "toan_7_b6",
    "chapterId": "toan_7_c3",
    "subjectId": "toan",
    "grade": 7,
    "title": "Bài 6: Định lí và chứng minh định lí song song"
  },
  {
    "id": "toan_7_b7",
    "chapterId": "toan_7_c4",
    "subjectId": "toan",
    "grade": 7,
    "title": "Bài 7: Tổng ba góc trong một tam giác"
  },
  {
    "id": "toan_7_b8",
    "chapterId": "toan_7_c4",
    "subjectId": "toan",
    "grade": 7,
    "title": "Bài 8: Các trường hợp bằng nhau của tam giác"
  },
  {
    "id": "toan_7_b9",
    "chapterId": "toan_7_c4",
    "subjectId": "toan",
    "grade": 7,
    "title": "Bài 9: Tam giác cân và Định lí Py-ta-go"
  },
  {
    "id": "toan_8_b1",
    "chapterId": "toan_8_c1",
    "subjectId": "toan",
    "grade": 8,
    "title": "Bài 1: Đơn thức và đa thức nhiều biến"
  },
  {
    "id": "toan_8_b2",
    "chapterId": "toan_8_c1",
    "subjectId": "toan",
    "grade": 8,
    "title": "Bài 2: Các phép tính cộng trừ nhân chia đa thức"
  },
  {
    "id": "toan_8_b3",
    "chapterId": "toan_8_c2",
    "subjectId": "toan",
    "grade": 8,
    "title": "Bài 3: 7 Hằng đẳng thức đáng nhớ"
  },
  {
    "id": "toan_8_b4",
    "chapterId": "toan_8_c2",
    "subjectId": "toan",
    "grade": 8,
    "title": "Bài 4: Phân tích đa thức thành nhân tử"
  },
  {
    "id": "toan_8_b5",
    "chapterId": "toan_8_c3",
    "subjectId": "toan",
    "grade": 8,
    "title": "Bài 5: Tứ giác (Hình thang cân, Hình bình hành, Hình chữ nhật)"
  },
  {
    "id": "toan_8_b6",
    "chapterId": "toan_8_c3",
    "subjectId": "toan",
    "grade": 8,
    "title": "Bài 6: Hình thoi và Hình vuông"
  },
  {
    "id": "toan_8_b7",
    "chapterId": "toan_8_c4",
    "subjectId": "toan",
    "grade": 8,
    "title": "Bài 7: Định lí Thalès trong tam giác"
  },
  {
    "id": "toan_8_b8",
    "chapterId": "toan_8_c4",
    "subjectId": "toan",
    "grade": 8,
    "title": "Bài 8: Tam giác đồng dạng"
  },
  {
    "id": "toan_9_b1",
    "chapterId": "toan_9_c1",
    "subjectId": "toan",
    "grade": 9,
    "title": "Bài 1: Phương trình bậc nhất hai ẩn & Hệ phương trình"
  },
  {
    "id": "toan_9_b2",
    "chapterId": "toan_9_c1",
    "subjectId": "toan",
    "grade": 9,
    "title": "Bài 2: Giải hệ phương trình (Phương pháp thế & Cộng đại số)"
  },
  {
    "id": "toan_9_b3",
    "chapterId": "toan_9_c3",
    "subjectId": "toan",
    "grade": 9,
    "title": "Bài 3: Căn bậc hai & Căn thức bậc hai"
  },
  {
    "id": "toan_9_b4",
    "chapterId": "toan_9_c3",
    "subjectId": "toan",
    "grade": 9,
    "title": "Bài 4: Các phép biến đổi biểu thức chứa căn"
  },
  {
    "id": "toan_9_b5",
    "chapterId": "toan_9_c4",
    "subjectId": "toan",
    "grade": 9,
    "title": "Bài 5: Tỉ số lượng giác góc nhọn (sin, cos, tan, cot)"
  },
  {
    "id": "toan_9_b6",
    "chapterId": "toan_9_c4",
    "subjectId": "toan",
    "grade": 9,
    "title": "Bài 6: Hệ thức lượng trong tam giác vuông"
  },
  {
    "id": "toan_9_b7",
    "chapterId": "toan_9_c6",
    "subjectId": "toan",
    "grade": 9,
    "title": "Bài 7: Phương trình bậc hai một ẩn ax² + bx + c = 0"
  },
  {
    "id": "toan_9_b8",
    "chapterId": "toan_9_c6",
    "subjectId": "toan",
    "grade": 9,
    "title": "Bài 8: Định lí Vi-ét và Ứng dụng tính nhẩm nghiệm"
  },
  {
    "id": "van_6_b1",
    "chapterId": "van_6_c1",
    "subjectId": "van",
    "grade": 6,
    "title": "Đọc hiểu: Bài học đường đời đầu tiên (Dế Mèn - Tô Hoài)"
  },
  {
    "id": "van_6_b2",
    "chapterId": "van_6_c1",
    "subjectId": "van",
    "grade": 6,
    "title": "Thực hành Tiếng Việt: Từ đơn, từ phức, từ láy"
  },
  {
    "id": "van_6_b3",
    "chapterId": "van_6_c2",
    "subjectId": "van",
    "grade": 6,
    "title": "Đọc hiểu: Chuyện cổ tích về loài người (Xuân Quỳnh)"
  },
  {
    "id": "van_6_b4",
    "chapterId": "van_6_c2",
    "subjectId": "van",
    "grade": 6,
    "title": "Thực hành Tiếng Việt: Biện pháp tu từ so sánh, điệp từ"
  },
  {
    "id": "van_6_b5",
    "chapterId": "van_6_c3",
    "subjectId": "van",
    "grade": 6,
    "title": "Đọc hiểu: Cô bé bán diêm (An-đéc-xen)"
  },
  {
    "id": "van_6_b6",
    "chapterId": "van_6_c3",
    "subjectId": "van",
    "grade": 6,
    "title": "Thực hành Tiếng Việt: Cụm danh từ, cụm động từ"
  },
  {
    "id": "van_6_b7",
    "chapterId": "van_6_c4",
    "subjectId": "van",
    "grade": 6,
    "title": "Đọc hiểu: Hoa bìm & Ca dao quê hương"
  },
  {
    "id": "van_6_b8",
    "chapterId": "van_6_c4",
    "subjectId": "van",
    "grade": 6,
    "title": "Thực hành Tiếng Việt: Thơ lục bát, vần chân, vần lưng"
  },
  {
    "id": "van_7_b1",
    "chapterId": "van_7_c1",
    "subjectId": "van",
    "grade": 7,
    "title": "Đọc hiểu: Bầy chim chìa vôi (Nguyễn Quang Thiều)"
  },
  {
    "id": "van_7_b2",
    "chapterId": "van_7_c1",
    "subjectId": "van",
    "grade": 7,
    "title": "Thực hành Tiếng Việt: Mở rộng trạng ngữ trong câu"
  },
  {
    "id": "van_7_b3",
    "chapterId": "van_7_c2",
    "subjectId": "van",
    "grade": 7,
    "title": "Đọc hiểu: Đồng dao mùa xuân (Nguyễn Khoa Điềm)"
  },
  {
    "id": "van_7_b4",
    "chapterId": "van_7_c2",
    "subjectId": "van",
    "grade": 7,
    "title": "Thực hành Tiếng Việt: Thơ bốn chữ, năm chữ & Ngắt nhịp"
  },
  {
    "id": "van_8_b1",
    "chapterId": "van_8_c1",
    "subjectId": "van",
    "grade": 8,
    "title": "Đọc hiểu: Lá cờ thêu sáu chữ vàng (Nguyễn Huy Tưởng)"
  },
  {
    "id": "van_8_b2",
    "chapterId": "van_8_c2",
    "subjectId": "van",
    "grade": 8,
    "title": "Đọc hiểu: Thu điếu (Nguyễn Khuyến)"
  },
  {
    "id": "van_8_b3",
    "chapterId": "van_8_c3",
    "subjectId": "van",
    "grade": 8,
    "title": "Đọc hiểu: Chiếu dời đô (Lý Công Uẩn)"
  },
  {
    "id": "van_9_b1",
    "chapterId": "van_9_c1",
    "subjectId": "van",
    "grade": 9,
    "title": "Đọc hiểu: Chuyện người con gái Nam Xương (Nguyễn Dữ)"
  },
  {
    "id": "van_9_b2",
    "chapterId": "van_9_c2",
    "subjectId": "van",
    "grade": 9,
    "title": "Đọc hiểu: Mùa xuân nho nhỏ (Thanh Hải)"
  },
  {
    "id": "anh_6_b1",
    "chapterId": "anh_6_c1",
    "subjectId": "anh",
    "grade": 6,
    "title": "Unit 1: My New School - Present Simple & Adverbs of frequency"
  },
  {
    "id": "anh_6_b2",
    "chapterId": "anh_6_c2",
    "subjectId": "anh",
    "grade": 6,
    "title": "Unit 2: My House - Prepositions of place & Rooms"
  },
  {
    "id": "anh_6_b3",
    "chapterId": "anh_6_c3",
    "subjectId": "anh",
    "grade": 6,
    "title": "Unit 3: My Friends - Personality adjectives & Appearances"
  },
  {
    "id": "anh_6_b4",
    "chapterId": "anh_6_c4",
    "subjectId": "anh",
    "grade": 6,
    "title": "Unit 4: My Neighbourhood - Comparative adjectives"
  },
  {
    "id": "anh_7_b1",
    "chapterId": "anh_7_c1",
    "subjectId": "anh",
    "grade": 7,
    "title": "Unit 1: Hobbies - Verbs of liking & Present Simple"
  },
  {
    "id": "anh_7_b2",
    "chapterId": "anh_7_c2",
    "subjectId": "anh",
    "grade": 7,
    "title": "Unit 2: Healthy Living - Simple sentences & Health advice"
  },
  {
    "id": "anh_7_b3",
    "chapterId": "anh_7_c3",
    "subjectId": "anh",
    "grade": 7,
    "title": "Unit 3: Community Service - Past Simple & Volunteer activities"
  },
  {
    "id": "anh_8_b1",
    "chapterId": "anh_8_c1",
    "subjectId": "anh",
    "grade": 8,
    "title": "Unit 1: Leisure Time - Verbs of preference + Gerunds / To-infinitives"
  },
  {
    "id": "anh_8_b2",
    "chapterId": "anh_8_c2",
    "subjectId": "anh",
    "grade": 8,
    "title": "Unit 2: Life in the Countryside - Comparative forms of adverbs"
  },
  {
    "id": "anh_9_b1",
    "chapterId": "anh_9_c1",
    "subjectId": "anh",
    "grade": 9,
    "title": "Unit 1: Local Community - Question words before to-infinitives & Phrasal verbs"
  },
  {
    "id": "anh_9_b2",
    "chapterId": "anh_9_c2",
    "subjectId": "anh",
    "grade": 9,
    "title": "Unit 2: City Life - Double comparatives (The more... the more...)"
  },
  {
    "id": "khtn_6_b1",
    "chapterId": "khtn_6_c1",
    "subjectId": "khtn",
    "grade": 6,
    "title": "Bài 1: Các phép đo (Dụng cụ đo, GHĐ, ĐCNN, Độ dài, Khối lượng)"
  },
  {
    "id": "khtn_6_b2",
    "chapterId": "khtn_6_c2",
    "subjectId": "khtn",
    "grade": 6,
    "title": "Bài 2: Các thể của chất (Rắn, Lỏng, Khí & Nóng chảy, Bay hơi)"
  },
  {
    "id": "khtn_6_b3",
    "chapterId": "khtn_6_c3",
    "subjectId": "khtn",
    "grade": 6,
    "title": "Bài 3: Tế bào - Đơn vị cơ bản của sự sống (Màng sinh chất, nhân)"
  },
  {
    "id": "khtn_6_b4",
    "chapterId": "khtn_6_c3",
    "subjectId": "khtn",
    "grade": 6,
    "title": "Bài 4: Tế bào nhân thực & nhân sơ; Tế bào thực vật & động vật"
  },
  {
    "id": "khtn_6_b5",
    "chapterId": "khtn_6_c4",
    "subjectId": "khtn",
    "grade": 6,
    "title": "Bài 5: Lực và tác dụng của lực (Lực tiếp xúc, Lực không tiếp xúc, Trọng lực)"
  },
  {
    "id": "khtn_6_b6",
    "chapterId": "khtn_6_c4",
    "subjectId": "khtn",
    "grade": 6,
    "title": "Bài 6: Lực ma sát và lực cản trong đời sống"
  },
  {
    "id": "khtn_7_b1",
    "chapterId": "khtn_7_c1",
    "subjectId": "khtn",
    "grade": 7,
    "title": "Bài 1: Nguyên tử và cấu tạo nguyên tử (Proton, nơtron, electron)"
  },
  {
    "id": "khtn_7_b2",
    "chapterId": "khtn_7_c2",
    "subjectId": "khtn",
    "grade": 7,
    "title": "Bài 2: Tốc độ chuyển động (Công thức v = s/t)"
  },
  {
    "id": "khtn_7_b3",
    "chapterId": "khtn_7_c3",
    "subjectId": "khtn",
    "grade": 7,
    "title": "Bài 3: Phản xạ ánh sáng và Định luật phản xạ ánh sáng"
  },
  {
    "id": "khtn_7_b4",
    "chapterId": "khtn_7_c4",
    "subjectId": "khtn",
    "grade": 7,
    "title": "Bài 4: Quang hợp ở thực vật (Phương trình quang hợp & các yếu tố)"
  },
  {
    "id": "khtn_8_b1",
    "chapterId": "khtn_8_c1",
    "subjectId": "khtn",
    "grade": 8,
    "title": "Bài 1: Phản ứng hóa học và Định luật bảo toàn khối lượng"
  },
  {
    "id": "khtn_8_b2",
    "chapterId": "khtn_8_c2",
    "subjectId": "khtn",
    "grade": 8,
    "title": "Bài 2: Khối lượng riêng và Áp suất chất lỏng"
  },
  {
    "id": "khtn_8_b3",
    "chapterId": "khtn_8_c3",
    "subjectId": "khtn",
    "grade": 8,
    "title": "Bài 3: Dòng điện, nguồn điện và Mạch điện cơ bản"
  },
  {
    "id": "khtn_9_b1",
    "chapterId": "khtn_9_c1",
    "subjectId": "khtn",
    "grade": 9,
    "title": "Bài 1: Hiđrocacbon: Metan (CH4) và Etilen (C2H4)"
  },
  {
    "id": "khtn_9_b2",
    "chapterId": "khtn_9_c2",
    "subjectId": "khtn",
    "grade": 9,
    "title": "Bài 2: Các thí nghiệm của Men-đen và Cấu trúc phân tử ADN"
  },
  {
    "id": "lsdl_6_b1",
    "chapterId": "lsdl_6_c1",
    "subjectId": "lsdl",
    "grade": 6,
    "title": "Bài 1: Lịch sử và cuộc sống (Ý nghĩa của việc học lịch sử)"
  },
  {
    "id": "lsdl_6_b2",
    "chapterId": "lsdl_6_c1",
    "subjectId": "lsdl",
    "grade": 6,
    "title": "Bài 2: Nguồn gốc loài người (Quá trình tiến hóa vượn người thành người)"
  },
  {
    "id": "lsdl_6_b3",
    "chapterId": "lsdl_6_c2",
    "subjectId": "lsdl",
    "grade": 6,
    "title": "Bài 3: Nhà nước Văn Lang - Âu Lạc (Thời đại Hùng Vương & An Dương Vương)"
  },
  {
    "id": "lsdl_6_b4",
    "chapterId": "lsdl_6_c3",
    "subjectId": "lsdl",
    "grade": 6,
    "title": "Bài 4: Trái Đất trong hệ Mặt Trời & Kinh độ, Vĩ độ, Bản đồ địa lý"
  },
  {
    "id": "lsdl_7_b1",
    "chapterId": "lsdl_7_c1",
    "subjectId": "lsdl",
    "grade": 7,
    "title": "Bài 1: Quá trình hình thành và phát triển của chế độ phong kiến Tây Âu"
  },
  {
    "id": "lsdl_7_b2",
    "chapterId": "lsdl_7_c2",
    "subjectId": "lsdl",
    "grade": 7,
    "title": "Bài 2: Ba lần kháng chiến chống quân xâm lược Mông - Nguyên thời Trần"
  },
  {
    "id": "lsdl_8_b1",
    "chapterId": "lsdl_8_c2",
    "subjectId": "lsdl",
    "grade": 8,
    "title": "Bài 1: Khởi nghĩa Tây Sơn và đại thắng quân Thanh năm 1789"
  },
  {
    "id": "lsdl_9_b1",
    "chapterId": "lsdl_9_c2",
    "subjectId": "lsdl",
    "grade": 9,
    "title": "Bài 1: Chiến dịch Điện Biên Phủ 1954 lừng lẫy năm châu"
  },
  {
    "id": "gdcd_6_b1",
    "chapterId": "gdcd_6_c1",
    "subjectId": "gdcd",
    "grade": 6,
    "title": "Bài 1: Tự hào về truyền thống gia đình, dòng họ"
  },
  {
    "id": "gdcd_6_b2",
    "chapterId": "gdcd_6_c2",
    "subjectId": "gdcd",
    "grade": 6,
    "title": "Bài 2: Yêu thương con người và Tôn trọng sự thật"
  },
  {
    "id": "gdcd_7_b1",
    "chapterId": "gdcd_7_c1",
    "subjectId": "gdcd",
    "grade": 7,
    "title": "Bài 1: Tự hào về truyền thống quê hương và Di sản văn hóa"
  },
  {
    "id": "gdcd_8_b1",
    "chapterId": "gdcd_8_c2",
    "subjectId": "gdcd",
    "grade": 8,
    "title": "Bài 1: Phòng, chống bạo lực học đường và Tuân thủ pháp luật"
  },
  {
    "id": "gdcd_9_b1",
    "chapterId": "gdcd_9_c1",
    "subjectId": "gdcd",
    "grade": 9,
    "title": "Bài 1: Lý tưởng sống của thanh niên và Trách nhiệm công dân"
  },
  {
    "id": "congnghe_6_b1",
    "chapterId": "congnghe_6_c1",
    "subjectId": "congnghe",
    "grade": 6,
    "title": "Bài 1: Khái quát về nhà ở và Ngôi nhà thông minh (Smart Home)"
  },
  {
    "id": "congnghe_6_b2",
    "chapterId": "congnghe_6_c2",
    "subjectId": "congnghe",
    "grade": 6,
    "title": "Bài 2: Sử dụng và bảo quản thực phẩm an toàn trong gia đình"
  },
  {
    "id": "congnghe_7_b1",
    "chapterId": "congnghe_7_c1",
    "subjectId": "congnghe",
    "grade": 7,
    "title": "Bài 1: Giới thiệu về trồng trọt và Đất trồng cây nông nghiệp"
  },
  {
    "id": "congnghe_8_b1",
    "chapterId": "congnghe_8_c1",
    "subjectId": "congnghe",
    "grade": 8,
    "title": "Bài 1: Tiêu chuẩn bản vẽ kĩ thuật và Hình chiếu vuông góc"
  },
  {
    "id": "congnghe_9_b1",
    "chapterId": "congnghe_9_c1",
    "subjectId": "congnghe",
    "grade": 9,
    "title": "Bài 1: Dụng cụ đo kiểm điện và Lắp đặt mạch điện gia đình cơ bản"
  }
];

const DEFAULT_QUESTIONS = [];

const DEFAULT_ASSIGNMENTS = [];

const DEFAULT_SUBMISSIONS = [];

const DEFAULT_EXAMS = [];

const DEFAULT_EXAM_ATTEMPTS = [];

const DEFAULT_ATTENDANCE = [];

const DEFAULT_MESSAGES = [];


const DEFAULT_FILES = [];

const INITIAL_STATE = {
  schoolInfo: {
    name: 'TH-THCS AMA TRANG LƠNG',
    address: 'Dliê Ya, Đắk Lắk',
    principal: 'Thầy Y Krơr Niê',
    phone: '0500.3871234',
    email: 'amatranglong.thcs@daklak.edu.vn'
  },
  academicYears: [
    { id: '2025-2026', name: 'Năm học 2025-2026', current: true, isCurrent: true },
    { id: '2026-2027', name: 'Năm học 2026-2027', current: false, isCurrent: false }
  ],
  selectedSchoolYear: '2025-2026',
  semesters: [
    { id: 'HK1', name: 'Học kỳ I', current: true },
    { id: 'HK2', name: 'Học kỳ II', current: false }
  ],
  grades: [6, 7, 8, 9],
  classes: [],
  subjects: DEFAULT_SUBJECTS,
  teachers: DEFAULT_TEACHERS,
  students: DEFAULT_STUDENTS,
  chapters: DEFAULT_CHAPTERS,
  lessons: DEFAULT_LESSONS,
  uploadedFiles: DEFAULT_FILES,
  questions: DEFAULT_QUESTIONS,
  assignments: DEFAULT_ASSIGNMENTS,
  submissions: DEFAULT_SUBMISSIONS,
  exams: DEFAULT_EXAMS,
  examAttempts: DEFAULT_EXAM_ATTEMPTS,
  attendance: DEFAULT_ATTENDANCE,
  messages: DEFAULT_MESSAGES,
  parents: [],
  rolesPermissions: {
    'admin': ['full_access'],
    'teacher': ['manage_lessons', 'manage_questions', 'manage_exams', 'grade_submissions', 'chat_parents', 'use_ai'],
    'student': ['view_lessons', 'submit_assignments', 'take_exams', 'view_grades'],
    'parent': ['view_grades', 'view_attendance', 'chat_teachers']
  },
  roleGroups: [
    {
      id: 'admin_super',
      name: 'Admin Cấp Cao',
      description: 'Quản trị viên toàn quyền hệ thống',
      isSystem: true,
      permissions: {
        'info': { read: true, edit: true, delete: true },
        'academicYear': { read: true, edit: true, delete: true },
        'classes': { read: true, edit: true, delete: true },
        'subjects': { read: true, edit: true, delete: true },
        'teachers': { read: true, edit: true, delete: true },
        'students': { read: true, edit: true, delete: true },
        'parents': { read: true, edit: true, delete: true },
        'reports': { read: true, edit: true, delete: true },
        'backup': { read: true, edit: true, delete: true },
        'permissions': { read: true, edit: true, delete: true },
        'lessons': { read: true, edit: true, delete: true },
        'questions': { read: true, edit: true, delete: true },
        'exams': { read: true, edit: true, delete: true },
        'gradebook': { read: true, edit: true, delete: true }
      }
    },
    {
      id: 'bgh',
      name: 'Ban Giám Hiệu (Hiệu trưởng / Phó HT)',
      description: 'Ban Giám hiệu nhà trường - Quản lý tổng thể',
      isSystem: false,
      permissions: {
        'info': { read: true, edit: true, delete: false },
        'academicYear': { read: true, edit: true, delete: false },
        'classes': { read: true, edit: true, delete: false },
        'subjects': { read: true, edit: true, delete: false },
        'teachers': { read: true, edit: true, delete: false },
        'students': { read: true, edit: true, delete: false },
        'parents': { read: true, edit: true, delete: false },
        'reports': { read: true, edit: true, delete: true },
        'backup': { read: true, edit: false, delete: false },
        'permissions': { read: true, edit: true, delete: false },
        'lessons': { read: true, edit: true, delete: false },
        'questions': { read: true, edit: true, delete: false },
        'exams': { read: true, edit: true, delete: false },
        'gradebook': { read: true, edit: true, delete: false }
      }
    },
    {
      id: 'to_truong',
      name: 'Tổ Trưởng Bộ Môn',
      description: 'Quản lý chuyên môn & kiểm tra bộ môn',
      isSystem: false,
      permissions: {
        'lessons': { read: true, edit: true, delete: true },
        'questions': { read: true, edit: true, delete: true },
        'exams': { read: true, edit: true, delete: true },
        'gradebook': { read: true, edit: true, delete: false },
        'reports': { read: true, edit: false, delete: false },
        'students': { read: true, edit: false, delete: false }
      }
    },
    {
      id: 'giao_vien',
      name: 'Giáo Viên Bộ Môn',
      description: 'Giảng dạy, ra đề, chấm điểm & quản lý học sinh',
      isSystem: false,
      permissions: {
        'lessons': { read: true, edit: true, delete: false },
        'questions': { read: true, edit: true, delete: false },
        'exams': { read: true, edit: true, delete: false },
        'gradebook': { read: true, edit: true, delete: false },
        'students': { read: true, edit: false, delete: false }
      }
    },
    {
      id: 'hoc_sinh',
      name: 'Học Sinh',
      description: 'Học sinh làm bài, luyện tập & xem kết quả',
      isSystem: false,
      permissions: {
        'student_lessons': { read: true, edit: false, delete: false },
        'student_exams': { read: true, edit: true, delete: false },
        'student_practice': { read: true, edit: true, delete: false },
        'student_grades': { read: true, edit: false, delete: false }
      }
    }
  ]
};

class LMSDatabase {
  generateUniqueTeacherUsername(teacher, existingTeachers = null) {
    const teachers = existingTeachers || this.getTeachers();
    const norm = (str) => String(str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/[^a-z0-9]/g, '');

    const nameParts = String(teacher.name || 'giaovien').trim().split(/\s+/);
    const firstName = norm(nameParts[nameParts.length - 1] || 'gv');
    
    let initials = '';
    if (nameParts.length > 1) {
      for (let i = 0; i < nameParts.length - 1; i++) {
        const part = norm(nameParts[i]);
        if (part.length > 0) initials += part.charAt(0);
      }
    }

    const baseUsername = `thcsamtl_${firstName}${initials}`;
    const takenUsernames = new Set(teachers.filter(t => t && t.id !== teacher.id).map(t => String(t.username || t.id || '').toLowerCase()));

    if (!takenUsernames.has(baseUsername)) {
      return baseUsername;
    }

    let counter = 2;
    while (takenUsernames.has(`${baseUsername}_${counter}`)) {
      counter++;
    }
    return `${baseUsername}_${counter}`;
  }

  deleteTeacher(id) {
    const tId = String(id);
    if (this.state.teachers) {
      this.state.teachers = this.state.teachers.filter(t => String(t.id) !== tId);
      if (this.state.users) {
        this.state.users = this.state.users.filter(u => String(u.id) !== tId && String(u.id) !== `t_${tId}` && String(u.refId) !== tId);
      }
      this.syncAllUsersFromEntities();
      this._saveAfterExplicitDelete(true);
    }
  }

  deleteTeachersBatch(ids) {
    const idSet = new Set(ids.map(id => String(id)));
    if (this.state.teachers) {
      this.state.teachers = this.state.teachers.filter(t => !idSet.has(String(t.id)));
      if (this.state.users) {
        this.state.users = this.state.users.filter(u => !idSet.has(String(u.id)) && !idSet.has(String(u.refId)));
      }
      this.syncAllUsersFromEntities();
      this._saveAfterExplicitDelete(true);
    }
  }

  updateStudentAvatar(id, avatarUrl) {
    const idx = this.state.students.findIndex(s => s.id === id);
    if (idx !== -1) {
      this.state.students[idx].avatarUrl = avatarUrl;
      this.save();
    }
  }

  updateStudentAvatarsBatch(avatarMap) {
    // avatarMap is Object { studentId: avatarUrl }
    if (this.state.students) {
      this.state.students.forEach(s => {
        if (avatarMap[s.id]) {
          s.avatarUrl = avatarMap[s.id];
        }
      });
      this.save();
    }
  }
  generateUniqueUsername(student, existingStudents = null) {
    const students = existingStudents || this.getStudents();
    const norm = (str) => String(str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/[^a-z0-9]/g, '');

    const classCode = norm(student.classId || '6a');
    const nameParts = String(student.name || 'hocsinh').trim().split(/\s+/);
    const firstName = norm(nameParts[nameParts.length - 1] || 'hs');
    
    let initials = '';
    if (nameParts.length > 1) {
      for (let i = 0; i < nameParts.length - 1; i++) {
        const part = norm(nameParts[i]);
        if (part.length > 0) initials += part.charAt(0);
      }
    }

    const baseUsername = `${classCode}_${firstName}${initials ? '_' + initials : ''}`;
    const takenUsernames = new Set(students.filter(s => s && s.id !== student.id).map(s => String(s.username || s.id || '').toLowerCase()));

    if (!takenUsernames.has(baseUsername)) {
      return baseUsername;
    }

    if (student.dob && student.dob.includes('-')) {
      const dobParts = student.dob.split('-');
      if (dobParts.length === 3) {
        const dayMonth = `${dobParts[2]}${dobParts[1]}`;
        const candidateWithDob = `${baseUsername}_${dayMonth}`;
        if (!takenUsernames.has(candidateWithDob)) {
          return candidateWithDob;
        }
      }
    }

    let counter = 2;
    while (takenUsernames.has(`${baseUsername}_${counter}`)) {
      counter++;
    }
    return `${baseUsername}_${counter}`;
  }

  _countCoreData(st) {
    if (!st || typeof st !== 'object') return 0;
    const keys = ['teachers', 'students', 'classesList', 'classes', 'exams', 'assignments', 'questions', 'uploadedFiles', 'submissions', 'examAttempts', 'teachingTools'];
    return keys.reduce((sum, k) => sum + (Array.isArray(st[k]) ? st[k].length : 0), 0);
  }

  _getLastEditTime(st) {
    if (!st || typeof st !== 'object') return 0;
    return Math.max(st._importedAt || 0, st._restoredAt || 0, st._lastModified || 0);
  }

  _readSafeBackup() {
    if (typeof localStorage === 'undefined') return null;
    try {
      const raw = localStorage.getItem(SAFE_BACKUP_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      const base = (typeof INITIAL_STATE !== 'undefined') ? JSON.parse(JSON.stringify(INITIAL_STATE)) : {};
      return { ...base, ...parsed };
    } catch (e) {
      return null;
    }
  }

  _compactCloneForQuota(obj, maxStrLen = 50000, compactSafe = false, stripStatic = false) {
    if (!obj || typeof obj !== 'object') return obj;
    try {
      const staticTemplateKeys = new Set([
        'chapters', 'lessons', 'groupPermissions', 'roleGroups',
        'subjectsList', 'subjects', 'rolesPermissions', 'academicYears', 'semesters', 'grades'
      ]);
      const stripDeep = (val) => {
        if (typeof val === 'string') {
          return val.length > maxStrLen ? '' : val;
        }
        if (Array.isArray(val)) return val.map(stripDeep);
        if (val && typeof val === 'object') {
          const out = {};
          for (const k of Object.keys(val)) {
            if (stripStatic && val === obj && staticTemplateKeys.has(k)) continue;
            if (compactSafe && (k === 'dataUrl' || k === 'imageData' || k === 'pdfData' || k === 'fileContent' || k === 'base64' || k === 'attachmentDataUrl')) {
              out[k] = (typeof val[k] === 'string' && val[k].length <= 4096) ? val[k] : '';
            } else {
              out[k] = stripDeep(val[k]);
            }
          }
          return out;
        }
        return val;
      };
      const cloned = stripDeep(obj);
      if (compactSafe && Array.isArray(cloned.uploadedFiles)) {
        cloned.uploadedFiles = cloned.uploadedFiles.map(f => ({
          id: f.id, name: f.name, type: f.type, subject: f.subject, grade: f.grade,
          url: f.url || '', uploadedAt: f.uploadedAt || ''
        }));
      }
      return cloned;
    } catch (e) {
      return obj;
    }
  }

  _writeSafeBackup(st) {
    if (typeof localStorage === 'undefined' || !st || typeof st !== 'object') return false;
    if (this._countCoreData(st) <= 0) return false;
    // Store core-only compact snapshot (no static templates, no >8KB blobs) so SAFE_BACKUP_KEY takes minimal quota
    try {
      const compact = this._compactCloneForQuota(st, 8000, true, true);
      localStorage.setItem(SAFE_BACKUP_KEY, JSON.stringify(compact));
      return true;
    } catch (e) {
      return false;
    }
  }

  _openIdb() {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    return new Promise((resolve) => {
      try {
        const req = indexedDB.open('THCS_LMS_IDB_2026', 1);
        req.onupgradeneeded = (ev) => {
          try {
            const db = ev.target.result;
            if (!db.objectStoreNames.contains('snapshots')) {
              db.createObjectStore('snapshots');
            }
          } catch (e) {}
        };
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch (e) {
        resolve(null);
      }
    });
  }

  async _withIdbStore(mode, fn, fallbackVal = null) {
    const db = await this._openIdb();
    if (!db) return fallbackVal;
    return new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        try { if (typeof db.close === 'function') db.close(); } catch (e) {}
        resolve(val);
      };
      try {
        const tx = db.transaction('snapshots', mode);
        const store = tx.objectStore('snapshots');
        const req = fn(store);
        if (!req) { done(fallbackVal); return; }
        req.onsuccess = () => done(mode === 'readonly' ? ((req.result && typeof req.result === 'object') ? req.result : null) : true);
        req.onerror = () => done(fallbackVal);
        tx.onerror = () => done(fallbackVal);
      } catch (e) {
        done(fallbackVal);
      }
    });
  }

  async _saveToIdb(st) {
    if (!st || typeof st !== 'object' || this._countCoreData(st) <= 0) return false;
    try {
      const payload = JSON.parse(JSON.stringify(st));
      return await this._withIdbStore('readwrite', s => s.put(payload, 'latest'), false);
    } catch (e) {
      return false;
    }
  }

  async _readIdbBackup() {
    return await this._withIdbStore('readonly', s => s.get('latest'), null);
  }

  async _clearIdbBackup() {
    return await this._withIdbStore('readwrite', s => s.delete('latest'), false);
  }

  _persistLocalState(st, skipIdb = false) {
    if (!st || typeof st !== 'object') return false;
    let savedPrimary = false;
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(DB_KEY, JSON.stringify(st));
        savedPrimary = true;
      } catch (e) {
        console.warn('LocalStorage save warning, retrying with compacted payloads:', e);
        try {
          const trimmed50k = this._compactCloneForQuota(st, 50000, false);
          localStorage.setItem(DB_KEY, JSON.stringify(trimmed50k));
          savedPrimary = true;
        } catch (err2) {
          try {
            localStorage.removeItem(SAFE_BACKUP_KEY);
            const trimmed12k = this._compactCloneForQuota(st, 12000, true);
            localStorage.setItem(DB_KEY, JSON.stringify(trimmed12k));
            savedPrimary = true;
          } catch (err3) {
            console.error('Final fallback save error:', err3);
          }
        }
      }
      if (this._countCoreData(st) > 0) {
        this._writeSafeBackup(st);
      }
    }
    if (!skipIdb) {
      this._saveToIdb(st);
    }
    return savedPrimary;
  }

  constructor() {
    this.state = null;
    this._hasUnsyncedLocalChanges = false;
    this._allowEmptyServerSave = false;
    this._syncTimer = null;
    this._isSaving = false;
    this.init();
    this._lastSyncedVersion = 0;
    this._lastSyncedTime = 0;
    this._isSyncing = false;
    if (typeof window !== 'undefined') {
      setTimeout(() => this.syncFromServer(), 100);
      this.startRealtimeSync();
    }
  }

  _getCurrentClientRole() {
    if (typeof window !== 'undefined' && window.app) {
      return window.app.authenticatedUserRole || window.app.currentRole || '';
    }
    return '';
  }

  _isStudentTakingExam() {
    return !!(typeof window !== 'undefined' && window.app && (
      window.app.isProctoringActive ||
      window.app._examSessionActive ||
      window.app._activeStudentProctorClient
    ));
  }

  async syncIfVersionChanged() {
    if (typeof fetch === 'undefined') return;
    if (this._isSyncing || this._isSaving || this._isStudentTakingExam()) return;
    if (!this._lastSyncedVersion || this._countCoreData(this.state) === 0) {
      return this.syncFromServer();
    }
    const role = this._getCurrentClientRole();
    const cooldown = (role === 'student' || role === 'parent') ? 15000 : 6000;
    if (this._lastVersionCheckAt && (Date.now() - this._lastVersionCheckAt < cooldown)) {
      return;
    }
    this._lastVersionCheckAt = Date.now();
    try {
      const res = await fetch('/api/db/version?t=' + Date.now(), { cache: 'no-store' });
      if (res && res.ok) {
        const info = await res.json();
        if (info && info.version && info.version !== this._lastSyncedVersion) {
          await this.syncFromServer(true);
        }
      }
    } catch (e) {}
  }

  async syncFromServer(forceRefresh = false) {
    if (typeof fetch === 'undefined') return;
    if (this._isSyncing || this._isSaving) return;
    if (!forceRefresh && this._isStudentTakingExam()) return;
    this._isSyncing = true;
    this._lastVersionCheckAt = Date.now();
    try {
      // 1. Kiểm tra trạng thái nạp dữ liệu gần nhất: ưu tiên bảo vệ dữ liệu vừa import / phục hồi
      const isRecentlyModified = (this.state && this.state._importedAt && (Date.now() - this.state._importedAt < 60000)) ||
                                 (this.state && this.state._restoredAt && (Date.now() - this.state._restoredAt < 60000));

      if (this.state && isRecentlyModified) {
        if (!this._lastSyncedVersion || this.state._version !== this._lastSyncedVersion) {
          this.save(true);
        }
        return;
      }
      const fetchHeaders = {};
      if (!forceRefresh && this._lastSyncedVersion && this._lastSyncedTime && this._countCoreData(this.state) > 0 && !this._hasUnsyncedLocalChanges) {
        fetchHeaders['If-None-Match'] = `W/"db-v${this._lastSyncedVersion}-${this._lastSyncedTime}"`;
      }
      const res = await fetch('/api/db/state?t=' + Date.now(), { cache: 'no-store', headers: fetchHeaders });
      if (res && res.status === 304) {
        return;
      }
      if (res.ok) {
        const remoteState = await res.json();
        if (remoteState && typeof remoteState === 'object') {
          
          // NGUYÊN TẮC ĐỒNG BỘ CHUẨN (SINGLE SOURCE OF TRUTH - MASTER SOURCE):
          // Máy chủ là nguồn chuẩn duy nhất.
          // Bất kể máy chủ đang có dữ liệu hay vừa bị xóa trắng (0 lớp, 0 GV, 0 HS),
          // MỌI TRÌNH DUYỆT (Chrome, Cốc Cốc, Edge...) PHẢI nhận 100% dữ liệu từ máy chủ.
          // TUYỆT ĐỐI KHÔNG gom rác hay hồi sinh dữ liệu cũ từ LocalStorage đè lên máy chủ.
          const normStr = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/\s+/g, ' ').trim();

          // 1. Giáo viên: Nhận 100% từ máy chủ (khử trùng lặp nội bộ máy chủ nếu có)
          if (Array.isArray(remoteState.teachers)) {
            const tMap = new Map();
            remoteState.teachers.forEach(t => {
              if (!t || !t.name) return;
              const k = (t.code ? ('code:' + String(t.code).trim().toUpperCase()) : '') || ('id:' + String(t.id).trim().toLowerCase()) || ('name:' + normStr(t.name));
              if (!tMap.has(k)) tMap.set(k, t);
            });
            remoteState.teachers = Array.from(tMap.values());
          } else {
            remoteState.teachers = [];
          }

          // 2. Lớp học: Nhận 100% từ máy chủ (ưu tiên mảng không rỗng)
          const rawCls = (Array.isArray(remoteState.classesList) && remoteState.classesList.length > 0)
            ? remoteState.classesList
            : (Array.isArray(remoteState.classes) ? remoteState.classes : []);
          const cMap = new Map();
          rawCls.forEach(c => {
            if (!c) return;
            const rName = String(c.name || c.id || '').replace(/^Lớp\s*/i, '').trim();
            const nKey = rName.toUpperCase();
            if (!nKey || cMap.has(nKey)) return;
            let gradeNum = '6';
            const m = nKey.match(/\d+/);
            if (m) gradeNum = m[0];
            else if (c.grade) {
              const gm = String(c.grade).match(/\d+/);
              if (gm) gradeNum = gm[0];
            }
            cMap.set(nKey, {
              id: nKey,
              name: rName,
              grade: 'Khối ' + gradeNum,
              homeroomTeacher: c.homeroomTeacher || 'Chưa phân công',
              _userCreated: c._userCreated !== false
            });
          });
          remoteState.classesList = Array.from(cMap.values()).sort((a,b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
          remoteState.classes = remoteState.classesList;
          if (remoteState.classesList.length > 0 && !remoteState._demoClassesCleanedV2) {
            remoteState._demoClassesCleanedV2 = true;
          }

          // 3. Học sinh: Nhận 100% từ máy chủ
          if (Array.isArray(remoteState.students)) {
            const sMap = new Map();
            remoteState.students.forEach(s => {
              if (!s || !s.name) return;
              const code = (s.studentCode || s.code) ? String(s.studentCode || s.code).trim().toUpperCase() : '';
              const sid = s.id ? String(s.id).trim().toUpperCase() : '';
              const sDob = s.dob ? String(s.dob).trim() : '';
              const cName = String(s.classId || s.className || s.class || '').replace(/^Lớp\s*/i, '').trim().toUpperCase();
              const k = code ? ('code:' + code) : (sid ? ('id:' + sid) : ('nc:' + normStr(s.name) + '_' + cName + '_' + sDob));
              if (!sMap.has(k)) sMap.set(k, s);
            });
            remoteState.students = Array.from(sMap.values());
          } else {
            remoteState.students = [];
          }

          // 4. Các mảng dữ liệu nghiệp vụ: Nhận trực tiếp từ máy chủ
          ['parents', 'exams', 'questions', 'assignments', 'submissions', 'lessons', 'uploadedFiles', 'users', 'examAttempts', 'examViolationLogs', 'attendance'].forEach(k => {
            if (Array.isArray(remoteState[k])) {
              // Remote state is truth
            } else {
              remoteState[k] = [];
            }
          });

          // Đảm bảo không bao giờ bị mất danh mục môn học, năm học, khối lớp
          Object.keys(INITIAL_STATE).forEach(key => {
            if (!remoteState[key] || (Array.isArray(INITIAL_STATE[key]) && Array.isArray(remoteState[key]) && remoteState[key].length === 0 && INITIAL_STATE[key].length > 0)) {
              remoteState[key] = JSON.parse(JSON.stringify(INITIAL_STATE[key]));
            }
          });

          // Bảo toàn năm học đã chọn và đồng bộ hai chiều giữa Server và LocalStorage
          const localSavedYear = (typeof localStorage !== 'undefined' && localStorage.getItem('THCS_LMS_SELECTED_YEAR'));
          if (localSavedYear) {
            remoteState.selectedSchoolYear = localSavedYear;
          } else if (!remoteState.selectedSchoolYear) {
            remoteState.selectedSchoolYear = '2025-2026';
          }

          const localCount = this._countCoreData(this.state);
          const remoteCount = this._countCoreData(remoteState);
          const localEditedAt = this._getLastEditTime(this.state);
          const remoteClearedAt = remoteState._clearedAt || 0;

          let backupState = null;
          if (localCount === 0 && remoteCount === 0) {
            const lsCand = this._readSafeBackup();
            const idbCand = await this._readIdbBackup();
            const lsCnt = lsCand ? this._countCoreData(lsCand) : 0;
            const idbCnt = idbCand ? this._countCoreData(idbCand) : 0;
            if (idbCnt > 0 && (idbCnt >= lsCnt || this._getLastEditTime(idbCand) >= this._getLastEditTime(lsCand))) {
              backupState = idbCand;
            } else if (lsCnt > 0) {
              backupState = lsCand;
            }
          }

          const activeLocal = localCount > 0 ? this.state : backupState;
          const activeLocalCount = activeLocal ? this._countCoreData(activeLocal) : 0;
          const activeLocalEditedAt = activeLocal ? this._getLastEditTime(activeLocal) : 0;
          const hasClearOverride = (remoteClearedAt > 0 && remoteClearedAt > activeLocalEditedAt);

          // Bảo vệ chống mất sạch dữ liệu khi đẩy code GitHub / máy chủ khởi động lại rỗng HOẶC khi trình duyệt có thay đổi chưa kịp đẩy lên máy chủ:
          // Chỉ chấp nhận xóa trắng từ máy chủ khi thực sự có lệnh XÓA MỚI HƠN (_clearedAt > localEditedAt).
          if (activeLocalCount > 0 && !hasClearOverride && (remoteCount === 0 || this._hasUnsyncedLocalChanges)) {
            const reasonMsg = remoteCount === 0
              ? 'Server returned empty DB without a newer _clearedAt'
              : 'Local state has unsynced edits pending push';
            console.warn('🛡️ ' + reasonMsg + '. Preserving local data (' + activeLocalCount + ' records) & syncing to server!');
            const syncSavedAt = Math.max(this._getLastEditTime(activeLocal), Date.now());
            this.state = activeLocal;
            this.state._demoClassesCleanedV2 = true;
            this.state._lastModified = syncSavedAt;
            delete this.state._clearedAt;
            this.initUserGroupsAndPermissions();
            this._migrateDemoClasses();
            this._persistLocalState(this.state);
            try {
              const pushRes = await fetch('/api/db/save', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(this.state)
              });
              if (pushRes && pushRes.ok) {
                const pushData = await pushRes.json();
                if (pushData && pushData.version) {
                  this._lastSyncedVersion = pushData.version;
                  this._lastSyncedTime = pushData.timestamp || Date.now();
                  this.state._version = pushData.version;
                  this.state._lastModified = Math.max(this.state._lastModified || 0, pushData.timestamp || Date.now());
                }
                if (!this._saveQueued) {
                  this._hasUnsyncedLocalChanges = false;
                }
                this._persistLocalState(this.state, true);
              }
            } catch(pushErr) {}
            if (remoteCount === 0 && typeof window !== 'undefined' && window.app && !this._recoveredToastShown) {
              this._recoveredToastShown = true;
              try {
                if (window.app.showToast) window.app.showToast('🔄 Máy chủ vừa khởi động lại — Đã tự động bảo vệ & đồng bộ lại dữ liệu của trường lên máy chủ!');
              } catch(e) {}
            }
            if (backupState && typeof window !== 'undefined' && window.app) {
              try { if (window.app.renderSidebar) window.app.renderSidebar(); } catch(e) {}
              try { if (forceRefresh && typeof window.app.refreshCurrentView === 'function') window.app.refreshCurrentView(); } catch(e) {}
            }
            return;
          }

          if (remoteCount === 0 && hasClearOverride) {
            try { if (typeof localStorage !== 'undefined') localStorage.removeItem(SAFE_BACKUP_KEY); } catch(e) {}
            await this._clearIdbBackup();
            this._hasUnsyncedLocalChanges = false;
          }

          this._lastSyncedVersion = remoteState._version || Date.now();
          this._lastSyncedTime = remoteState._lastModified || Date.now();
          this.state = remoteState;
          this._hasUnsyncedLocalChanges = false;
          this._migrateDemoTeachersAndStudents();
          this._migrateDemoClasses();
          this.initUserGroupsAndPermissions();
          this._persistLocalState(this.state);

          if (typeof window !== 'undefined' && window.app) {
            try { if (window.app.initSchoolYearSwitcher) window.app.initSchoolYearSwitcher(); } catch(e) {}
            try { if (window.app.renderSidebar) window.app.renderSidebar(); } catch(e) {}
            // Cập nhật lại giao diện ngay lập tức để đồng bộ các thẻ thống kê KPI toàn trường
            try {
              if (forceRefresh) {
                if (typeof window.app.refreshCurrentView === 'function') {
                  window.app.refreshCurrentView();
                } else {
                  const curView = window.app.currentView || 'dashboard';
                  const viewport = document.getElementById('viewport') || document.getElementById('main-viewport');
                  if (viewport && window.app.render_dashboard && (curView === 'dashboard' || curView === 'info')) {
                    window.app.render_dashboard(viewport);
                  }
                }
              }
            } catch(e) {}
          }
          console.log('✅ LMS Central Database synchronized safely from Server across all devices!');
        }
      }
    } catch(err) {
      console.log('ℹ️ Server offline, using local state.');
    } finally {
      this._isSyncing = false;
    }
  }

  // =========================================================================
  // ⚡ HỆ THỐNG ĐỒNG BỘ THỜI GIAN THỰC ĐA TRÌNH DUYỆT (REAL-TIME HEARTBEAT SYNC)
  // =========================================================================
  startRealtimeSync() {
    if (typeof window === 'undefined' || typeof fetch === 'undefined') return;
    if (this._realtimeTimer) {
      clearInterval(this._realtimeTimer);
      clearTimeout(this._realtimeTimer);
      this._realtimeTimer = null;
    }

    // 1. Nhịp tim kiểm tra phiên bản thích ứng theo vai trò + random jitter (chống 2000 máy hỏi dồn 1 giây)
    const getPollDelay = () => {
      if (typeof document !== 'undefined' && document.hidden) return 15000;
      if (this._isStudentTakingExam()) return 45000;
      const role = this._getCurrentClientRole();
      if (role === 'student' || role === 'parent') {
        return 20000 + Math.floor(Math.random() * 10000);
      }
      if (!role) {
        return 12000 + Math.floor(Math.random() * 6000);
      }
      return 4500 + Math.floor(Math.random() * 1500);
    };

    const scheduleNextPoll = () => {
      if (this._realtimeTimer) clearTimeout(this._realtimeTimer);
      this._realtimeTimer = setTimeout(async () => {
        try {
          const isHidden = typeof document !== 'undefined' && document.hidden;
          if (!isHidden && !this._isStudentTakingExam() && !this._isSyncing && !this._isSaving && !this._hasUnsyncedLocalChanges) {
            this._lastVersionCheckAt = Date.now();
            const res = await fetch('/api/db/version?t=' + Date.now(), { cache: 'no-store' });
            if (res.ok) {
              const info = await res.json();
              if (info && info.version && this._lastSyncedVersion && info.version > this._lastSyncedVersion) {
                console.log('🔄 Phát hiện thay đổi dữ liệu trên máy chủ (v' + info.version + ' > v' + this._lastSyncedVersion + '). Tự động đồng bộ...');
                await this.syncFromServer(true);
              }
            }
          }
        } catch (e) {}
        scheduleNextPoll();
      }, getPollDelay());
      if (this._realtimeTimer && this._realtimeTimer.unref) this._realtimeTimer.unref();
    };
    scheduleNextPoll();

    // 2. Tự động kiểm tra ngay khi người dùng chuyển qua lại giữa các cửa sổ trình duyệt (Edge <-> Chrome <-> Cốc Cốc)
    window.addEventListener('focus', async () => {
      if (this._isSyncing || this._isSaving || this._hasUnsyncedLocalChanges || this._isStudentTakingExam()) return;
      const role = this._getCurrentClientRole();
      if ((role === 'student' || role === 'parent') && this._lastVersionCheckAt && (Date.now() - this._lastVersionCheckAt < 15000)) {
        return;
      }
      try {
        this._lastVersionCheckAt = Date.now();
        const res = await fetch('/api/db/version?t=' + Date.now(), { cache: 'no-store' });
        if (res.ok) {
          const info = await res.json();
          if (info && info.version && info.version !== this._lastSyncedVersion) {
            console.log('⚡ Chuyển cửa sổ trình duyệt: Đồng bộ phiên bản mới nhất từ máy chủ...');
            await this.syncFromServer(true);
          }
        }
      } catch (e) {}
    });

    // 3. Kênh truyền tin trực tiếp tức thì giữa các tab của cùng trình duyệt (BroadcastChannel)
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const bc = new BroadcastChannel('thcs_lms_channel');
        bc.onmessage = async (msg) => {
          if (!msg || !msg.data) return;
          if (msg.data.type === 'DATA_CHANGED' && (this._isSaving || this._hasUnsyncedLocalChanges)) return;
          if (msg.data.type === 'DATA_CHANGED' || msg.data.type === 'DATA_CLEARED') {
            console.log('⚡ Nhận tín hiệu thay đổi dữ liệu từ tab khác trong cùng trình duyệt...');
            await this.syncFromServer(true);
          }
        };
      }
    } catch(e) {}

    // 4. Đẩy ngay thay đổi còn chờ nếu người dùng F5 / đóng tab đột ngột
    if (!this._unloadFlushBound) {
      this._unloadFlushBound = true;
      const flushUnsyncedOnLeave = () => {
        if (!this.state || (!this._hasUnsyncedLocalChanges && !this._syncTimer)) return;
        if (this._syncTimer) {
          clearTimeout(this._syncTimer);
          this._syncTimer = null;
        }
        try { this._persistLocalState(this.state, true); } catch (e) {}
        try {
          const payload = JSON.stringify(this.state);
          fetch('/api/db/save', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: payload,
            keepalive: payload.length <= 60000
          }).catch(() => {});
        } catch (e) {}
      };
      window.addEventListener('pagehide', flushUnsyncedOnLeave);
      window.addEventListener('beforeunload', flushUnsyncedOnLeave);
    }
  }

  async uploadFile(file) {
    if (typeof fetch === 'undefined' || !file) return null;
    try {
      const res = await fetch('/api/upload', {
        method: 'POST',
        headers: {
          'Content-Type': file.type || 'application/octet-stream',
          'x-file-name': encodeURIComponent(file.name)
        },
        body: file
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.success) {
          return data;
        }
      }
    } catch (err) {
      console.warn('Server upload failed, falling back:', err);
    }
    return null;
  }

  
  // User Groups and RBAC Permissions State Initialization
  initUserGroupsAndPermissions() {
    if (!this.state) this.state = {};
    if (this.state.subjectsList === undefined) {
      this.state.subjectsList = [
        { id: 'sub_toan', code: 'TOAN', name: 'Toán học', periodsPerWeek: 4, type: 'Bắt buộc', grades: '6,7,8,9' },
        { id: 'sub_van', code: 'VAN', name: 'Ngữ văn', periodsPerWeek: 4, type: 'Bắt buộc', grades: '6,7,8,9' },
        { id: 'sub_anh', code: 'ANH', name: 'Tiếng Anh (Ngoại ngữ 1)', periodsPerWeek: 3, type: 'Bắt buộc', grades: '6,7,8,9' },
        { id: 'sub_khtn', code: 'KHTN', name: 'Khoa học tự nhiên', periodsPerWeek: 4, type: 'Bắt buộc', grades: '6,7,8,9' },
        { id: 'sub_lsdl', code: 'LSDL', name: 'Lịch sử và Địa lí', periodsPerWeek: 3, type: 'Bắt buộc', grades: '6,7,8,9' },
        { id: 'sub_gddc', code: 'GDCD', name: 'Giáo dục công dân', periodsPerWeek: 1, type: 'Bắt buộc', grades: '6,7,8,9' },
        { id: 'sub_tin', code: 'TIN', name: 'Tin học', periodsPerWeek: 1, type: 'Bắt buộc', grades: '6,7,8,9' },
        { id: 'sub_congnghe', code: 'CN', name: 'Công nghệ', periodsPerWeek: 1, type: 'Bắt buộc', grades: '6,7,8,9' },
        { id: 'sub_gdtc', code: 'GDTC', name: 'Giáo dục thể chất', periodsPerWeek: 2, type: 'Bắt buộc', grades: '6,7,8,9' },
        { id: 'sub_nghethuat', code: 'NT', name: 'Nghệ thuật (Âm nhạc, Mĩ thuật)', periodsPerWeek: 2, type: 'Bắt buộc', grades: '6,7,8,9' },
        { id: 'sub_hdtung', code: 'HDTN', name: 'Hoạt động trải nghiệm, hướng nghiệp', periodsPerWeek: 3, type: 'Bắt buộc', grades: '6,7,8,9' },
        { id: 'sub_gddp', code: 'GDDP', name: 'Nội dung giáo dục địa phương', periodsPerWeek: 1, type: 'Bắt buộc', grades: '6,7,8,9' }
      ];
    }

    if (!this.state) this.state = {};
    if (this.state.classesList === undefined) {
      this.state.classesList = [];
    }

    if (!this.state) this.state = {};
    if (this.state.academicYears === undefined) {
      this.state.academicYears = [
        {
          id: '2026-2027',
          name: 'Năm học 2026 - 2027',
          isCurrent: true,
          current: true,
          hk1: { startDate: '2026-09-05', endDate: '2027-01-15', status: 'active' },
          hk2: { startDate: '2027-01-16', endDate: '2027-05-31', status: 'upcoming' }
        },
        {
          id: '2025-2026',
          name: 'Năm học 2025 - 2026',
          isCurrent: false,
          current: false,
          hk1: { startDate: '2025-09-05', endDate: '2026-01-15', status: 'finished' },
          hk2: { startDate: '2026-01-16', endDate: '2026-05-31', status: 'finished' }
        }
      ];
    }

    if (!this.state) this.state = {};
    if (!this.state.userGroups) {
      this.state.userGroups = [
        { id: 'admin', name: 'Quản trị hệ thống (Admin)', code: 'ADMIN', description: 'Quyền tối cao toàn hệ thống' },
        { id: 'bgh', name: 'Ban Giám Hiệu (BGH)', code: 'BGH', description: 'Chỉ đạo & Giám sát dạy học' },
        { id: 'totruong', name: 'Tổ trưởng chuyên môn', code: 'TOTRUONG', description: 'Quản lý tổ bộ môn & duyệt KHBD' },
        { id: 'giaovien', name: 'Giáo viên bộ môn', code: 'GIAOVIEN', description: 'Giảng dạy, giao bài tập & chấm điểm' },
        { id: 'nhanvien', name: 'Nhân viên văn phòng', code: 'NHANVIEN', description: 'Quản lý hồ sơ & thiết bị' },
        { id: 'hocsinh', name: 'Học sinh', code: 'HOCSINH', description: 'Học tập & làm bài thi' },
        { id: 'phuhuynh', name: 'Phụ huynh học sinh', code: 'PHUHUYNH', description: 'Theo dõi kết quả & điểm danh' }
      ];
    }

    if (!this.state.groupPermissions) {
      this.state.groupPermissions = {};
      const allMenus = ['years', 'school_info_view', 'user_groups', 'user_management', 'classes', 'subjects', 'teachers', 'students', 'parents', 'reports', 'backup', 'lessons', 'questions', 'assignments', 'exams', 'grading', 'ai_picker', 'attendance', 'messages', 'ai_hub'];
      
      this.state.userGroups.forEach(g => {
        this.state.groupPermissions[g.id] = {};
        allMenus.forEach(m => {
          this.state.groupPermissions[g.id][m] = {
            view: true,
            edit: g.id === 'admin' || g.id === 'bgh' || g.id === 'giaovien',
            delete: g.id === 'admin',
            import: g.id === 'admin' || g.id === 'bgh',
            export: true,
            showMenu: true
          };
        });
      });
    }

    if (!this.state.users || this.state.users.length === 0) {
      this.state.users = [
        { id: 'usr_admin', name: 'Quản trị viên hệ thống', username: 'admin', groupId: 'admin', status: 'active', phone: '', email: '' }
      ];
    }
    this.syncAllUsersFromEntities();
  }

  syncAllUsersFromEntities() {
    if (!this.state) this.state = {};
    if (!this.state.users) this.state.users = [];

    const existingUsers = this.state.users;
    const userMap = new Map();

    // 1. Giữ lại các tài khoản quản trị hệ thống / users hiện có
    existingUsers.forEach(u => {
      if (u && (u.id || u.username)) {
        const key = String(u.id || u.username);
        userMap.set(key, u);
        if (u.username) userMap.set(String(u.username), u);
        if (u.refId) userMap.set(String(u.refId), u);
      }
    });

    // 2. Đồng bộ từ Giáo viên (teachers)
    const teachers = this.state.teachers || [];
    teachers.forEach((t, idx) => {
      const uid = t.id ? (String(t.id).startsWith('usr_') || String(t.id).startsWith('t_') ? String(t.id) : `t_${t.id}`) : `t_${t.username || idx}`;
      const existing = userMap.get(uid) || userMap.get(String(t.id)) || userMap.get(String(t.username));
      const userObj = {
        id: existing ? existing.id : uid,
        name: t.name || 'Giáo viên',
        username: t.username || `thcsamtl_${t.id || 'gv_' + idx}`,
        groupId: t.groupId || (t.role === 'bgh' ? 'bgh' : t.role === 'totruong' ? 'totruong' : 'giaovien'),
        status: existing ? (existing.status || 'active') : (t.status || 'active'),
        phone: t.phone || '',
        email: t.email || '',
        sourceType: 'teacher',
        refId: t.id
      };
      userMap.set(String(userObj.id), userObj);
      if (t.username) userMap.set(String(t.username), userObj);
      if (t.id) userMap.set(String(t.id), userObj);
    });

    // 3. Đồng bộ từ Học sinh (students)
    const students = this.state.students || [];
    students.forEach((s, idx) => {
      const uid = s.id ? (String(s.id).startsWith('usr_') || String(s.id).startsWith('s_') ? String(s.id) : `s_${s.id}`) : `s_${s.username || idx}`;
      const existing = userMap.get(uid) || userMap.get(String(s.id)) || userMap.get(String(s.username));
      const userObj = {
        id: existing ? existing.id : uid,
        name: s.name || 'Học sinh',
        username: s.username || `thcsamtl_${s.id || 'hs_' + idx}`,
        groupId: 'hocsinh',
        status: existing ? (existing.status || 'active') : (s.status || 'active'),
        phone: s.phone || '',
        email: s.email || '',
        classId: s.classId || '',
        sourceType: 'student',
        refId: s.id
      };
      userMap.set(String(userObj.id), userObj);
      if (s.username) userMap.set(String(s.username), userObj);
      if (s.id) userMap.set(String(s.id), userObj);
    });

    // 4. Đồng bộ từ Phụ huynh (parents)
    const parents = this.state.parents || [];
    parents.forEach((p, idx) => {
      const uid = p.id ? (String(p.id).startsWith('usr_') || String(p.id).startsWith('p_') ? String(p.id) : `p_${p.id}`) : `p_${p.username || idx}`;
      const existing = userMap.get(uid) || userMap.get(String(p.id)) || userMap.get(String(p.username));
      const userObj = {
        id: existing ? existing.id : uid,
        name: p.name || 'Phụ huynh',
        username: p.username || `ph_${p.phone || p.id || 'ph_' + idx}`,
        groupId: 'phuhuynh',
        status: existing ? (existing.status || 'active') : (p.status || 'active'),
        phone: p.phone || '',
        email: p.email || '',
        studentId: p.studentId || '',
        sourceType: 'parent',
        refId: p.id
      };
      userMap.set(String(userObj.id), userObj);
      if (p.username) userMap.set(String(p.username), userObj);
      if (p.id) userMap.set(String(p.id), userObj);
    });

    // Gom danh sách unique theo id
    const uniqueUsers = [];
    const seenIds = new Set();
    for (const u of userMap.values()) {
      if (u && u.id && !seenIds.has(u.id)) {
        seenIds.add(u.id);
        uniqueUsers.push(u);
      }
    }

    this.state.users = uniqueUsers;
    return uniqueUsers;
  }

  getAllUsers() {
    return this.syncAllUsersFromEntities();
  }

  init() {
    const data = localStorage.getItem(DB_KEY);
    if (data) {
      try {
        this.state = JSON.parse(data);
        // Guarantee all state keys exist
        if (!this.state || typeof this.state !== 'object') {
          this.resetToDefault(false);
        } else {
          Object.keys(INITIAL_STATE).forEach(key => {
            if (this.state[key] === undefined || this.state[key] === null) {
              this.state[key] = JSON.parse(JSON.stringify(INITIAL_STATE[key]));
            }
          });
        }
      } catch (e) {
        console.error('Failed to parse database state, resetting to default.', e);
        this.resetToDefault(false);
      }
    } else {
      const backup = this._readSafeBackup();
      if (backup && this._countCoreData(backup) > 0 && !(backup._clearedAt && backup._clearedAt > this._getLastEditTime(backup))) {
        this.state = backup;
        try { localStorage.setItem(DB_KEY, JSON.stringify(this.state)); } catch (e) {}
      } else {
        this.resetToDefault(false);
      }
    }

    if (this.state && this._countCoreData(this.state) === 0 && !this.state._clearedAt) {
      const backup = this._readSafeBackup();
      if (backup && this._countCoreData(backup) > 0) {
        this.state = backup;
      }
    }

    this._migrateDemoTeachersAndStudents();
    this.initUserGroupsAndPermissions();
    // Migration: ensure all teachers have username & password saved
    this._migrateTeacherCredentials();
    // Migration: ensure all students have username & password saved
    this._migrateStudentCredentials();
    this._migrateUploadedFiles();
    this._migrateDefaultExams();
    this._migrateAssignmentsAndSubmissions();
    this._migrateDemoClasses();
    this._migrateRemainingDemoData();
    this.cleanupDuplicateEntities();
  }

  // =========================================================================
  // 🧹 KHỬ TRÙNG LẶP THỰC THỂ DỮ LIỆU TỰ ĐỘNG (DEDUPLICATION ENGINE)
  // =========================================================================
  cleanupDuplicateEntities() {
    if (!this.state || typeof this.state !== 'object') return;
    this.cleanupDuplicateClasses();
    this.cleanupDuplicateTeachers();
    this.cleanupDuplicateStudents();
    this.cleanupDuplicateAcademicYears();
  }

  cleanupDuplicateClasses() {
    if (!this.state) return;
    const list = (Array.isArray(this.state.classesList) && this.state.classesList.length > 0)
      ? this.state.classesList
      : (Array.isArray(this.state.classes) ? this.state.classes : []);
    const map = new Map();
    list.forEach(c => {
      if (!c) return;
      const rawName = String(c.name || c.id || '').replace(/^Lớp\s*/i, '').trim();
      const norm = rawName.toUpperCase();
      if (!norm) return;

      let gradeNum = '6';
      const m = norm.match(/\d+/);
      if (m) gradeNum = m[0];
      else if (c.grade) {
        const gm = String(c.grade).match(/\d+/);
        if (gm) gradeNum = gm[0];
      }
      const cleanGrade = 'Khối ' + gradeNum;
      const homeroom = c.homeroomTeacher && c.homeroomTeacher !== 'Chưa phân công' ? c.homeroomTeacher : null;

      if (!map.has(norm)) {
        map.set(norm, {
          id: norm,
          name: rawName,
          grade: cleanGrade,
          homeroomTeacher: homeroom || 'Chưa phân công',
          _userCreated: c._userCreated !== false
        });
      } else {
        const ex = map.get(norm);
        if ((!ex.homeroomTeacher || ex.homeroomTeacher === 'Chưa phân công') && homeroom) {
          ex.homeroomTeacher = homeroom;
        }
        if (c._userCreated !== false) ex._userCreated = true;
      }
    });

    const sortedClasses = Array.from(map.values()).sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
    );
    this.state.classesList = sortedClasses;
    this.state.classes = sortedClasses.map(c => ({
      id: c.name,
      name: c.name,
      grade: parseInt(String(c.grade).replace(/\D/g, '')) || 6,
      homeroomTeacher: c.homeroomTeacher || 'Chưa phân công',
      _userCreated: c._userCreated !== false
    }));
  }

  cleanupDuplicateTeachers() {
    if (!this.state || !Array.isArray(this.state.teachers)) return;
    const map = new Map();
    const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/\s+/g, ' ').trim();

    this.state.teachers.forEach(t => {
      if (!t || !t.name) return;
      const nName = norm(t.name);
      if (!nName) return;
      const code = t.code ? String(t.code).trim().toUpperCase() : '';
      const key = code ? ('code:' + code) : ('name:' + nName);

      if (!map.has(key)) {
        const subList = Array.isArray(t.subjects) && t.subjects.length > 0 ? t.subjects : (t.subjectId ? [t.subjectId] : []);
        const classList = Array.isArray(t.classes) ? t.classes : [];
        map.set(key, { ...t, subjects: subList, classes: classList });
      } else {
        const ex = map.get(key);
        if (!ex.code && code) ex.code = code;
        if (!ex.phone && t.phone) ex.phone = t.phone;
        if (!ex.email && t.email) ex.email = t.email;
        if (!ex.dob && t.dob) ex.dob = t.dob;
        if (!ex.isHomeroom && t.isHomeroom) ex.isHomeroom = t.isHomeroom;
        if (!ex.username && t.username) ex.username = t.username;

        const tSubs = Array.isArray(t.subjects) && t.subjects.length > 0 ? t.subjects : (t.subjectId ? [t.subjectId] : []);
        ex.subjects = [...new Set([...(ex.subjects || []), ...tSubs])];
        ex.subjectId = ex.subjects[0] || ex.subjectId || 'toan';

        const tClasses = Array.isArray(t.classes) ? t.classes : [];
        ex.classes = [...new Set([...(ex.classes || []), ...tClasses])];
      }
    });

    this.state.teachers = Array.from(map.values());
  }

  cleanupDuplicateStudents() {
    if (!this.state || !Array.isArray(this.state.students)) return;
    const map = new Map();
    const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/\s+/g, ' ').trim();

    this.state.students.forEach((s, idx) => {
      if (!s || !s.name) return;
      const nName = norm(s.name);
      const cClass = String(s.classId || s.className || s.class || '').replace(/^Lớp\s*/i, '').trim().toUpperCase();
      const code = (s.studentCode || s.code) ? String(s.studentCode || s.code).trim().toUpperCase() : '';
      const sid = s.id ? String(s.id).trim().toUpperCase() : '';
      const sDob = s.dob ? String(s.dob).trim() : '';

      let key = '';
      if (code) {
        key = 'code:' + code;
      } else if (sid) {
        key = 'id:' + sid;
      } else if (sDob) {
        key = 'ncd:' + nName + '_' + cClass + '_' + sDob;
      } else {
        key = 'raw_' + idx;
      }

      if (!map.has(key)) {
        map.set(key, s);
      } else {
        const ex = map.get(key);
        if (!ex.studentCode && code) ex.studentCode = code;
        if (!ex.code && code) ex.code = code;
        if (!ex.dob && s.dob) ex.dob = s.dob;
        if (!ex.gender && s.gender) ex.gender = s.gender;
        if (!ex.phone && s.phone) ex.phone = s.phone;
        if (!ex.parentPhone && s.parentPhone) ex.parentPhone = s.parentPhone;
      }
    });

    this.state.students = Array.from(map.values());
  }

  cleanupDuplicateAcademicYears() {
    if (!this.state) return;
    const rawYears = Array.isArray(this.state.academicYears) ? this.state.academicYears : [];
    const yearMap = new Map();
    rawYears.forEach(y => {
      if (!y) return;
      const rawId = String(y.id || '').replace('year_', '').replace('_', '-').trim();
      if (!rawId) return;
      if (!yearMap.has(rawId)) {
        yearMap.set(rawId, {
          id: rawId,
          name: y.name || ('Năm học ' + rawId),
          current: !!(y.current || y.isCurrent),
          isCurrent: !!(y.current || y.isCurrent)
        });
      } else {
        const ex = yearMap.get(rawId);
        if (y.current || y.isCurrent) {
          ex.current = true;
          ex.isCurrent = true;
        }
      }
    });

    if (!yearMap.has('2026-2027')) {
      yearMap.set('2026-2027', { id: '2026-2027', name: 'Năm học 2026-2027', current: true, isCurrent: true });
    }
    if (!yearMap.has('2025-2026')) {
      yearMap.set('2025-2026', { id: '2025-2026', name: 'Năm học 2025-2026', current: false, isCurrent: false });
    }

    this.state.academicYears = Array.from(yearMap.values());
    const selYear = this.state.selectedSchoolYear ? String(this.state.selectedSchoolYear).replace('year_', '').replace('_', '-').trim() : '2026-2027';
    this.state.selectedSchoolYear = selYear;
    this.state.academicYears.forEach(y => {
      y.current = (y.id === selYear);
      y.isCurrent = (y.id === selYear);
    });
  }

  _migrateTeacherCredentials() {
    if (!this.state.teachers || !Array.isArray(this.state.teachers)) return;
    let changed = false;
    const norm = (str) => String(str || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/[^a-z0-9]/g, '');
    this.state.teachers = this.state.teachers.map(t => {
      if (!t.username) {
        // Generate username inline WITHOUT calling getTeachers() to avoid recursion
        const parts = String(t.name || 'giaovien').trim().split(/\s+/);
        const firstName = norm(parts[parts.length - 1] || 'gv');
        let initials = '';
        if (parts.length > 1) {
          for (let i = 0; i < parts.length - 1; i++) {
            const p = norm(parts[i]);
            if (p.length > 0) initials += p.charAt(0);
          }
        }
        t.username = `thcsamtl_${firstName}${initials}`;
        changed = true;
      }
      if (!t.password) {
        t.password = 'gv123456';
        changed = true;
      }
      return t;
    });
    if (changed) {
      const role = this._getCurrentClientRole();
      if (role === 'admin' || role === 'teacher') this.save();
      else this._persistLocalState(this.state);
    }
  }

  _migrateDefaultExams() {
    if (!this.state) this.state = {};
    if (!this.state.exams || !Array.isArray(this.state.exams)) {
      this.state.exams = [];
    }
  }

  
  _migrateDemoClasses() {
    if (!this.state) this.state = {};
    if (!Array.isArray(this.state.classesList)) this.state.classesList = [];
    if (!Array.isArray(this.state.classes)) this.state.classes = [];

    // Đã dọn lớp demo rồi (hoặc trường đã tự nạp lớp) thì KHÔNG xóa lớp người dùng đẩy vào (kể cả 6A, 7A, 8A, 9A)
    if (this.state._demoClassesCleanedV2) return;

    const demoClassIds = new Set([
      'cls_6a', 'cls_6b', 'cls_6c', 'cls_7a', 'cls_7b', 'cls_7c',
      'cls_8a', 'cls_8b', 'cls_8c', 'cls_9a', 'cls_9b', 'cls_9c',
      '6A', '6B', '6C', '7A', '7B', '7C', '8A', '8B', '8C', '9A', '9B', '9C',
      '6A1', '6A2', '6A3', '6A4', '7A1', '7A2', '7B1', '7B2', '7B3', '7B4',
      '8A1', '8A2', '8C1', '8C2', '8C3', '8C4', '9A1', '9A2', '9D1', '9D2', '9D3', '9D4'
    ]);
    const demoTeachers = new Set(['Chu Văn Giáp', 'Cao Thị Ngọc Châu', 'Trần Thanh Xuân', 'Lê Thị Liên Hương', 'Nông Văn Dũng']);
    const activeStudentClasses = new Set(
      (Array.isArray(this.state.students) ? this.state.students : [])
        .map(s => s && String(s.classId || s.className || '').replace(/^Lớp\s*/i, '').trim().toUpperCase())
        .filter(Boolean)
    );

    const isDemoEntry = (c) => {
      if (!c) return true;
      if (c._userCreated) return false;
      const cid = String(c.id || '').trim();
      const cname = String(c.name || '').replace(/^Lớp\s*/i, '').trim();
      const normName = cname.toUpperCase();
      if (activeStudentClasses.has(normName) || activeStudentClasses.has(cid.toUpperCase())) return false;
      const gv = String(c.homeroomTeacher || '').trim();
      const hasDemoTeacher = demoTeachers.has(gv);
      const isDefaultGv = !gv || gv === 'Chưa phân công' || hasDemoTeacher;
      return (demoClassIds.has(cid) || demoClassIds.has(cname) || demoClassIds.has(normName)) && isDefaultGv;
    };

    const prevLen = this.state.classesList.length + this.state.classes.length;
    this.state.classesList = this.state.classesList.filter(c => !isDemoEntry(c));
    this.state.classes = this.state.classes.filter(c => !isDemoEntry(c));
    this.state._demoClassesCleanedV2 = true;

    if (this.state.classesList.length + this.state.classes.length !== prevLen) {
      try { localStorage.setItem(DB_KEY, JSON.stringify(this.state)); } catch(e) {}
    }
  }

  _migrateRemainingDemoData() {
    if (!this.state) this.state = {};
    if (!Array.isArray(this.state.questions)) this.state.questions = [];
    if (!Array.isArray(this.state.uploadedFiles)) this.state.uploadedFiles = [];
    if (!Array.isArray(this.state.teachingTools)) this.state.teachingTools = [];
  }

  _migrateDemoTeachersAndStudents() {
    if (!this.state) this.state = {};
    if (!Array.isArray(this.state.teachers)) this.state.teachers = [];
    if (!Array.isArray(this.state.students)) this.state.students = [];
    if (!Array.isArray(this.state.parents)) this.state.parents = [];
    if (!Array.isArray(this.state.attendance)) this.state.attendance = [];
    if (!Array.isArray(this.state.users)) this.state.users = [];

    // Dọn các tài khoản giáo viên/BGH mẫu cũ (usr_1..usr_4) nếu chưa có hồ sơ giáo viên thực tế
    if (this.state.teachers.length === 0 && !this.state._demoUsersCleanedV1) {
      const legacyDemoIds = new Set(['usr_1', 'usr_2', 'usr_3', 'usr_4']);
      const legacyDemoUsernames = new Set(['thcsamtl_chau', 'thcsamtl_xuan', 'thcsamtl_lienhuong', 'thcsamtl_giap']);
      const prevLen = this.state.users.length;
      this.state.users = this.state.users.filter(u => {
        if (!u) return false;
        const uid = String(u.id || '').trim();
        const uname = String(u.username || '').trim().toLowerCase();
        if ((legacyDemoIds.has(uid) || legacyDemoUsernames.has(uname)) && !u.refId) {
          return false;
        }
        return true;
      });
      this.state._demoUsersCleanedV1 = true;
      if (this.state.users.length === 0) {
        this.state.users = [
          { id: 'usr_admin', name: 'Quản trị viên hệ thống', username: 'admin', groupId: 'admin', status: 'active', phone: '', email: '' }
        ];
      }
      if (this.state.users.length !== prevLen) {
        try { if (typeof localStorage !== 'undefined') localStorage.setItem(DB_KEY, JSON.stringify(this.state)); } catch (e) {}
      }
    }

    // Dọn dữ liệu mẫu cũ trong Thùng rác hệ thống nếu còn sót
    if (Array.isArray(this.state.recycleBin) && this.state.recycleBin.length > 0 && !this.state._demoRecycleCleanedV1) {
      const demoTrashNames = new Set(['Phạm Minh Nhật (Lớp 6A)', 'Bài 3: Phép cộng và phép trừ số tự nhiên', 'Câu 12: Tìm x biết x + 15 = 45']);
      this.state.recycleBin = this.state.recycleBin.filter(r => r && !demoTrashNames.has(r.itemName));
      this.state._demoRecycleCleanedV1 = true;
    }
  }

  _migrateAssignmentsAndSubmissions() {
    if (!this.state) this.state = {};
    if (!this.state.assignments || !Array.isArray(this.state.assignments)) {
      this.state.assignments = [];
    }
    if (!this.state.submissions || !Array.isArray(this.state.submissions)) {
      this.state.submissions = [];
    }

    // Clean out all demo assignments and submissions
    const demoAsmIds = new Set(['asm_1', 'asm_demo_1', 'asm_1787381537654']);
    const demoSubIds = new Set(['sub_1', 'sub_2', 'sub_demo_1']);

    const prevAsmLen = this.state.assignments.length;
    const prevSubLen = this.state.submissions.length;

    this.state.assignments = this.state.assignments.filter(a => {
      if (!a) return false;
      const id = String(a.id || '').toLowerCase();
      const title = String(a.title || '').toLowerCase();
      if (demoAsmIds.has(a.id)) return false;
      if (id.includes('demo') || id.includes('sample') || title.includes('[demo]')) return false;
      return true;
    });

    const validAsmIds = new Set(this.state.assignments.map(a => a.id));
    this.state.submissions = this.state.submissions.filter(s => {
      if (!s) return false;
      const id = String(s.id || '').toLowerCase();
      if (demoSubIds.has(s.id)) return false;
      if (id.includes('demo') || id.includes('sample')) return false;
      return validAsmIds.has(s.assignmentId);
    });

    if (this.state.assignments.length !== prevAsmLen || this.state.submissions.length !== prevSubLen) {
      if (this.save) this.save();
    }
  }

  _migrateUploadedFiles() {
    if (!this.state) this.state = {};
    if (!this.state.uploadedFiles || !Array.isArray(this.state.uploadedFiles)) {
      this.state.uploadedFiles = [];
    }
    if (!this.state.lessons || !Array.isArray(this.state.lessons)) {
      this.state.lessons = [];
    }

    // Purge demo mock files so user has a clean slate
    const demoFileIds = new Set(['khbd_toan6_tap_hop', 'khbd_toan6_bai2', 'slide_powerpoint_toan6', 'nanobanana_slide_math', 'nanobanana_infographic']);
    const demoLessonIds = new Set(['toan_c1_b1', 'toan_c1_b2', 'toan_c2_b1', 'van_c1_b1', 'van_c1_b2', 'anh_c1_b1', 'tin_c1_b1', 'tin_c2_b1', 'khtn_c1_b1']);
    
    const prevFilesLen = this.state.uploadedFiles.length;
    const prevLessonsLen = this.state.lessons.length;

    this.state.uploadedFiles = this.state.uploadedFiles.filter(f => !demoFileIds.has(f.id));
    this.state.lessons = this.state.lessons.filter(l => !demoLessonIds.has(l.id));

    if (this.state.uploadedFiles.length !== prevFilesLen || this.state.lessons.length !== prevLessonsLen) {
      if (this.save) this.save();
    }
  }

  _migrateStudentCredentials() {
    if (!this.state.students || !Array.isArray(this.state.students)) return;
    let changed = false;
    this.state.students = this.state.students.map((s, idx) => {
      // Username = Mã học sinh (id)
      if (!s.username || s.username !== s.id) {
        s.username = s.id;
        changed = true;
      }
      if (!s.password) {
        s.password = 'hs123456';
        changed = true;
      }
      return s;
    });
    if (changed) {
      const role = this._getCurrentClientRole();
      if (role === 'admin' || role === 'teacher') this.save();
      else this._persistLocalState(this.state);
    }
  }

  getVisitCount() {
    if (!this.state) this.state = {};
    if (this.state.visitCount === undefined || this.state.visitCount === null) {
      this.state.visitCount = 0;
    }
    return this.state.visitCount;
  }

  getRecycleBin() {
    if (!this.state) this.state = {};
    if (!this.state.recycleBin || !Array.isArray(this.state.recycleBin)) {
      this.state.recycleBin = [];
    }
    return this.state.recycleBin;
  }

  moveToRecycleBin(itemType, targetTable, itemName, originalData, deletedBy = 'Người dùng') {
    const bin = this.getRecycleBin();
    bin.unshift({
      id: 'trash_' + Date.now(),
      itemType: itemType,
      targetTable: targetTable,
      itemName: itemName,
      originalData: originalData,
      deletedAt: new Date().toISOString(),
      deletedBy: deletedBy
    });
    if (this.save) this.save();
  }

  restoreFromRecycleBin(trashId) {
    const bin = this.getRecycleBin();
    const idx = bin.findIndex(b => b.id === trashId);
    if (idx === -1) return false;

    const item = bin[idx];
    const targetTable = item.targetTable;

    if (!this.state[targetTable]) this.state[targetTable] = [];
    
    // Check if item already exists in target array
    const existingIdx = this.state[targetTable].findIndex(x => x.id === item.originalData.id);
    if (existingIdx === -1) {
      this.state[targetTable].push(item.originalData);
    } else {
      this.state[targetTable][existingIdx] = item.originalData;
    }

    // Remove from recycle bin
    bin.splice(idx, 1);
    if (this.save) this.save();
    return true;
  }

  purgeRecycleBinItem(trashId) {
    const bin = this.getRecycleBin();
    const idx = bin.findIndex(b => b.id === trashId);
    if (idx !== -1) {
      bin.splice(idx, 1);
      if (this.save) this.save();
      return true;
    }
    return false;
  }

  getSelectedSchoolYear() {
    try {
      if (typeof localStorage !== 'undefined') {
        const localSaved = localStorage.getItem('THCS_LMS_SELECTED_YEAR');
        if (localSaved) {
          if (!this.state) this.state = {};
          this.state.selectedSchoolYear = localSaved;
          return localSaved;
        }
      }
    } catch (e) {}

    if (!this.state) this.state = {};
    if (!this.state.selectedSchoolYear) {
      if (Array.isArray(this.state.academicYears)) {
        const active = this.state.academicYears.find(y => y.current || y.isCurrent);
        if (active && active.id) {
          this.state.selectedSchoolYear = active.id.replace('year_', '').replace('_', '-');
        }
      }
      if (!this.state.selectedSchoolYear) {
        this.state.selectedSchoolYear = '2025-2026';
      }
    }
    return this.state.selectedSchoolYear;
  }

  setSelectedSchoolYear(yearId) {
    if (!yearId) return;
    const cleanId = String(yearId).replace('year_', '').replace('_', '-');
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('THCS_LMS_SELECTED_YEAR', cleanId);
      }
    } catch (e) {}

    if (!this.state) this.state = {};
    this.state.selectedSchoolYear = cleanId;

    if (Array.isArray(this.state.academicYears)) {
      this.state.academicYears.forEach(y => {
        const yClean = (y.id || '').replace('year_', '').replace('_', '-');
        const isMatch = (y.id === cleanId || yClean === cleanId || (y.name && y.name.includes(cleanId)));
        y.current = isMatch;
        y.isCurrent = isMatch;
      });
    }
    if (this.save) this.save();

    // Đồng bộ tức thì lên Server
    if (typeof fetch !== 'undefined') {
      try {
        fetch('/api/db/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(this.state)
        }).catch(() => {});
      } catch(e) {}
    }
  }

  getAcademicYearsList() {
    if (!this.state) this.state = {};
    if (!this.state.academicYears || !Array.isArray(this.state.academicYears) || this.state.academicYears.length === 0) {
      this.state.academicYears = [
        { id: '2025-2026', name: 'Năm học 2025-2026', current: true, isCurrent: true },
        { id: '2026-2027', name: 'Năm học 2026-2027', current: false, isCurrent: false }
      ];
    }
    return this.state.academicYears;
  }

  _saveAfterExplicitDelete(immediate = false) {
    this._allowEmptyServerSave = true;
    if (this.state && typeof this.state === 'object') {
      this.state._forceOverwrite = true;
    }
    return this.save(immediate);
  }

  save(immediate = false) {
    this._hasUnsyncedLocalChanges = true;
    if (this.state && typeof this.state === 'object') {
      this.state._lastModified = Date.now();
      if (this._countCoreData(this.state) > 0 && (!this.state._clearedAt || this.state._lastModified >= this.state._clearedAt)) {
        delete this.state._clearedAt;
      }
    }
    this._persistLocalState(this.state);

    // Không bao giờ tự đẩy bản ghi 0 dữ liệu lên ghi đè máy chủ nếu không có lệnh xóa hợp lệ
    const coreCount = this._countCoreData(this.state);
    if (coreCount === 0 && (!this.state || !this.state._clearedAt) && !this._allowEmptyServerSave) {
      this._hasUnsyncedLocalChanges = false;
      return Promise.resolve(false);
    }

    // Asynchronously debounced sync to Central Server (Real-time 150ms)
    const doServerSave = async () => {
      this._syncTimer = null;
      if (typeof fetch === 'undefined' || !this.state) return false;
      if (this._countCoreData(this.state) === 0 && !this.state._clearedAt && !this._allowEmptyServerSave) {
        this._hasUnsyncedLocalChanges = false;
        return false;
      }
      if (this._isSaving) {
        this._saveQueued = true;
        const activeP = this._activeSavePromise;
        if (activeP) {
          try { return !!(await activeP); } catch (e) { return false; }
        }
        return false;
      }
      this._isSaving = true;
      let lastSaveOk = false;
      const runSave = (async () => {
        try {
          do {
            this._saveQueued = false;
            const saveStartedModified = this.state ? (this.state._lastModified || 0) : 0;
            const res = await fetch('/api/db/save', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(this.state)
            });
            if (res.ok) {
              lastSaveOk = true;
              this._allowEmptyServerSave = false;
              if (this.state) {
                delete this.state._forceOverwrite;
                delete this.state._allowEmptyServerSave;
              }
              const data = await res.json();
              if (!this._saveQueued && (!this.state || (this.state._lastModified || 0) <= saveStartedModified)) {
                this._hasUnsyncedLocalChanges = false;
              }
              if (data && data.version) {
                this._lastSyncedVersion = data.version;
                this._lastSyncedTime = data.timestamp || Date.now();
                if (this.state) {
                  this.state._version = data.version;
                  this.state._lastModified = Math.max(this.state._lastModified || 0, data.timestamp || Date.now());
                }
              }
            } else if (res.status === 409) {
              lastSaveOk = false;
              this._allowEmptyServerSave = false;
              console.warn('Server rejected stale/empty save (409 conflict) — preserving server truth & syncing.');
              if (this._countCoreData(this.state) === 0) {
                this._hasUnsyncedLocalChanges = false;
                this._saveQueued = false;
              }
            } else {
              lastSaveOk = false;
              console.warn('Server save HTTP error:', res.status);
            }
          } while (this._saveQueued);
        } catch(e) {
          lastSaveOk = false;
          console.warn('Server save warning:', e);
        } finally {
          this._isSaving = false;
          this._activeSavePromise = null;
        }

        // Broadcast tức thì tới các tab khác của cùng trình duyệt
        if (lastSaveOk) {
          try {
            if (typeof BroadcastChannel !== 'undefined') {
              const bc = new BroadcastChannel('thcs_lms_channel');
              bc.postMessage({ type: 'DATA_CHANGED', timestamp: Date.now() });
              bc.close();
            }
          } catch(e) {}
        }
        return lastSaveOk;
      })();
      this._activeSavePromise = runSave;
      return runSave;
    };

    if (immediate) {
      if (this._syncTimer) clearTimeout(this._syncTimer);
      return doServerSave();
    } else {
      if (this._syncTimer) clearTimeout(this._syncTimer);
      this._syncTimer = setTimeout(doServerSave, 150);
    }
  }

  // =========================================================================
  // 🧹 XÓA TRẮNG TOÀN DIỆN MÁY CHỦ & MỌI TRÌNH DUYỆT (CENTRALIZED DATA WIPE)
  // =========================================================================
  async clearCoreData() {
    if (!this.state) return;
    this.state.teachers = [];
    this.state.students = [];
    this.state.classesList = [];
    this.state.classes = [];
    this.state.parents = [];
    this.state.submissions = [];
    this.state.examAttempts = [];
    this.state.attendance = [];
    this.state.recycleBin = [];
    this.state.users = [
      { id: 'usr_admin', name: 'Quản trị viên hệ thống', username: 'admin', groupId: 'admin', status: 'active', phone: '', email: '' }
    ];
    this.state._demoUsersCleanedV1 = true;
    this.state._demoClassesCleanedV2 = true;
    this.state._clearedAt = Date.now();
    this.state._lastModified = Date.now();
    this._hasUnsyncedLocalChanges = false;

    try {
      localStorage.setItem(DB_KEY, JSON.stringify(this.state));
      localStorage.removeItem(SAFE_BACKUP_KEY);
    } catch (e) {}
    try { await this._clearIdbBackup(); } catch (e) {}

    if (typeof fetch !== 'undefined') {
      try {
        const res = await fetch('/api/db/clear', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          });
        if (res.ok) {
          const data = await res.json();
          if (data && data.version) {
            this._lastSyncedVersion = data.version;
            this._lastSyncedTime = data.timestamp || Date.now();
          }
        }
      } catch (e) {
        try {
          await fetch('/api/db/save', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(this.state),
            });
        } catch(err) {}
      }
    }

    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const bc = new BroadcastChannel('thcs_lms_channel');
        bc.postMessage({ type: 'DATA_CLEARED', timestamp: Date.now() });
        bc.close();
      }
    } catch(e) {}
  }

  resetToDefault(syncToServer = true) {
    this.state = JSON.parse(JSON.stringify(INITIAL_STATE));
    if (syncToServer) {
      this.save();
    } else {
      this._persistLocalState(this.state, true);
    }
  }

  _prepareImportedState(jsonData) {
    try {
      const parsed = typeof jsonData === 'string' ? JSON.parse(jsonData) : jsonData;
      if (parsed && typeof parsed === 'object' && (
        parsed.schoolInfo || parsed.classesList || parsed.classes ||
        parsed.students || parsed.teachers || parsed.exams || parsed.users
      )) {
        const base = (typeof INITIAL_STATE !== 'undefined') ? JSON.parse(JSON.stringify(INITIAL_STATE)) : {};
        Object.keys(base).forEach(k => {
          if (parsed[k] === undefined || parsed[k] === null) {
            parsed[k] = base[k];
          }
        });

        // Bảo toàn danh sách lớp học trong file sao lưu (kể cả khi chỉ có classes hoặc chỉ có students)
        const rawCls = (Array.isArray(parsed.classesList) && parsed.classesList.length > 0)
          ? parsed.classesList
          : (Array.isArray(parsed.classes) ? parsed.classes : []);
        const clsList = rawCls.map(c => ({ ...c, _userCreated: true }));
        if (clsList.length === 0 && Array.isArray(parsed.students) && parsed.students.length > 0) {
          const seenCls = new Set();
          parsed.students.forEach(s => {
            if (!s) return;
            const cName = String(s.classId || s.className || s.class || '').replace(/^Lớp\s*/i, '').trim();
            const key = cName.toUpperCase();
            if (!key || seenCls.has(key)) return;
            seenCls.add(key);
            const m = key.match(/\d+/);
            clsList.push({
              id: key,
              name: cName,
              grade: 'Khối ' + (m ? m[0] : '6'),
              homeroomTeacher: 'Chưa phân công',
              _userCreated: true
            });
          });
        }
        parsed.classesList = clsList;
        parsed.classes = clsList.map(c => ({
          id: c.name || c.id,
          name: c.name || c.id,
          grade: parseInt(String(c.grade).replace(/\D/g, ''), 10) || 6,
          homeroomTeacher: c.homeroomTeacher || 'Chưa phân công',
          _userCreated: true
        }));
        parsed._demoClassesCleanedV2 = true;
        delete parsed._clearedAt;
        parsed._restoredAt = Date.now();
        parsed._lastModified = Date.now();
        parsed.updatedAt = new Date().toISOString();

        this.state = parsed;
        this._migrateDemoTeachersAndStudents();
        this.initUserGroupsAndPermissions();
        this.cleanupDuplicateEntities();
        this._hasUnsyncedLocalChanges = true;
        this._persistLocalState(this.state, true);
        return true;
      }
    } catch (e) {
      console.error('Import failed', e);
    }
    return false;
  }

  importData(jsonData) {
    if (!this._prepareImportedState(jsonData)) return false;
    this._saveToIdb(this.state);
    // Cưỡng bức đồng bộ ngay lập tức lên Central Server mà không bị debounce hoặc hủy
    if (typeof fetch !== 'undefined') {
      fetch('/api/db/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.state),
      }).then(res => {
        if (res && res.ok) this._hasUnsyncedLocalChanges = false;
      }).catch(() => {});
    }
    return true;
  }

  async importDataAndSync(jsonData) {
    if (!this._prepareImportedState(jsonData)) return false;
    try { await this._saveToIdb(this.state); } catch (e) {}
    if (typeof fetch !== 'undefined') {
      try {
        const res = await fetch('/api/db/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(this.state)
        });
        if (res && res.ok) {
          const data = await res.json();
          if (data && data.version) {
            this._lastSyncedVersion = data.version;
            this._lastSyncedTime = data.timestamp || Date.now();
            this.state._version = data.version;
            this.state._lastModified = Math.max(this.state._lastModified || 0, data.timestamp || Date.now());
          }
          this._hasUnsyncedLocalChanges = false;
          this._persistLocalState(this.state, true);
        }
      } catch (e) {}
    }
    return true;
  }

  exportData() {
    return JSON.stringify(this.state, null, 2);
  }

  // --- GETTERS & MUTATORS ---


  getUploadedFiles() {
    if (!this.state) this.state = {};
    if (!this.state.uploadedFiles || !Array.isArray(this.state.uploadedFiles)) {
      this.state.uploadedFiles = (typeof DEFAULT_FILES !== 'undefined' && Array.isArray(DEFAULT_FILES))
        ? JSON.parse(JSON.stringify(DEFAULT_FILES))
        : [];
    }
    // Auto-normalize file extension and format for PDF
    if (Array.isArray(this.state.uploadedFiles)) {
      this.state.uploadedFiles.forEach(f => {
        if (!f) return;
        const dUrl = f.dataUrl || f.url || '';
        const name = (f.name || '').toLowerCase();
        if (dUrl.startsWith('data:application/pdf') || dUrl.includes('application/pdf') || name.endsWith('.pdf')) {
          f.ext = '.pdf';
        }
      });
    }
    return this.state.uploadedFiles;
  }
  addUploadedFile(file) {
    if (!this.state.uploadedFiles) this.state.uploadedFiles = [];
    this.state.uploadedFiles.unshift(file);
    this.save();
  }
  updateUploadedFile(id, updatedData) {
    if (!this.state.uploadedFiles) return;
    const idx = this.state.uploadedFiles.findIndex(f => f.id === id);
    if (idx !== -1) {
      this.state.uploadedFiles[idx] = { ...this.state.uploadedFiles[idx], ...updatedData };
      this.save();
    }
  }
  deleteUploadedFile(id) {
    if (!this.state.uploadedFiles) return;
    this.state.uploadedFiles = this.state.uploadedFiles.filter(f => f.id !== id);
    this.save();
  }


  toggleShareFile(fileId) {
    if (!this.state) this.state = {};
    this.state.uploadedFiles = this.state.uploadedFiles || [];
    const file = this.state.uploadedFiles.find(f => f && f.id === fileId);
    if (file) {
      file.isShared = !file.isShared;
      this.save();
      return file.isShared;
    }
    return false;
  }

  getSchoolInfo() {
    if (this.state && this.state.schoolInfo) {
      if (!this.state.schoolInfo.address || this.state.schoolInfo.address.includes('Dliêya')) {
        this.state.schoolInfo.address = 'Dliê Ya, Đắk Lắk';
      }
    }
    return (this.state && this.state.schoolInfo) ? this.state.schoolInfo : {};
  }
  updateSchoolInfo(info) {
    this.state.schoolInfo = { ...this.state.schoolInfo, ...info };
    this.save();
  }

  getAcademicYears() { return this.state.academicYears || []; }
  addAcademicYear(year) {
    this.state.academicYears.push(year);
    this.save();
  }

  getSemesters() { return this.state.semesters || []; }
  setSemesterActive(semesterId) {
    this.state.semesters.forEach(s => s.current = (s.id === semesterId));
    this.save();
  }

  getClassesList() {
    if (!this.state.classesList) this.state.classesList = [];
    return this.state.classesList;
  }

  getClasses() {
    if (!this.state.classesList) this.state.classesList = [];
    if (this.state.classesList.length > 0) {
      return this.state.classesList.map(c => ({
        id: c.name || c.id,
        name: c.name || c.id,
        grade: c.grade || (c.name ? c.name.charAt(0) : '6'),
        homeroomTeacher: c.homeroomTeacher || 'Chưa phân công'
      }));
    }
    return this.state.classes || [];
  }

  addClass(cls, skipSave = false) {
    if (!this.state.classesList) this.state.classesList = [];
    if (!this.state.classes) this.state.classes = [];

    const name = (cls.name || cls.id || 'Lớp mới').toString().trim();
    const id = cls.id || ('cls_' + name.toLowerCase().replace(/[^a-z0-9]/g, ''));
    const grade = cls.grade || (name.match(/\d+/) ? name.match(/\d+/)[0] : '6');
    const homeroomTeacher = cls.homeroomTeacher || 'Chưa phân công';

    const existingIdx = this.state.classesList.findIndex(c => (c.name || '').toUpperCase() === name.toUpperCase() || c.id === id);
    const newCls = { id, name, grade, homeroomTeacher, studentCount: cls.studentCount || 0, _userCreated: true };
    this.state._demoClassesCleanedV2 = true;

    if (existingIdx !== -1) {
      this.state.classesList[existingIdx] = { ...this.state.classesList[existingIdx], ...newCls };
    } else {
      this.state.classesList.push(newCls);
    }

    const classIdxInClasses = this.state.classes.findIndex(c => (c.id || '').toUpperCase() === name.toUpperCase() || (c.name || '').toUpperCase() === name.toUpperCase());
    if (classIdxInClasses !== -1) {
      this.state.classes[classIdxInClasses] = { id: name, name, grade: parseInt(grade) || 6, room: cls.room || 'Phòng học', homeroomTeacherId: null, _userCreated: true };
    } else {
      this.state.classes.push({ id: name, name, grade: parseInt(grade) || 6, room: cls.room || 'Phòng học', homeroomTeacherId: null, _userCreated: true });
    }
    if (!skipSave) this.save(true);
    return newCls;
  }

  deleteClass(classId) {
    if (this.state.classesList) {
      const target = this.state.classesList.find(c => c.id === classId || c.name === classId);
      const targetName = target ? target.name : classId;
      this.state.classesList = this.state.classesList.filter(c => c.id !== classId && c.name !== classId);
      if (this.state.classes) {
        this.state.classes = this.state.classes.filter(c => c.id !== classId && c.name !== classId && c.id !== targetName && c.name !== targetName);
      }
    }
    this._saveAfterExplicitDelete(true);
  }

  deleteClassesBatch(classIds) {
    const set = new Set(classIds.map(id => String(id)));
    if (this.state.classesList) {
      const namesToDelete = new Set();
      this.state.classesList.forEach(c => {
        if (set.has(String(c.id)) || set.has(String(c.name))) {
          if (c.name) namesToDelete.add(String(c.name));
          if (c.id) namesToDelete.add(String(c.id));
        }
      });
      this.state.classesList = this.state.classesList.filter(c => !set.has(String(c.id)) && !set.has(String(c.name)));
      if (this.state.classes) {
        this.state.classes = this.state.classes.filter(c => !set.has(String(c.id)) && !set.has(String(c.name)) && !namesToDelete.has(String(c.id)) && !namesToDelete.has(String(c.name)));
      }
    }
    this._saveAfterExplicitDelete(true);
  }

  getSubjects() {
    if (this.state && Array.isArray(this.state.subjects) && this.state.subjects.length > 0) {
      return this.state.subjects;
    }
    if (this.state && Array.isArray(this.state.subjectsList) && this.state.subjectsList.length > 0) {
      const iconMap = {
        TOAN: '📐', VAN: '📖', ANH: '🇬🇧', KHTN: '🔬', LSDL: '🗺️', TIN: '💻', GDCD: '⚖️',
        CN: '🛠️', GDTC: '⚽', NT: '🎨', HDTN: '🌟', GDDP: '🏛️'
      };
      return this.state.subjectsList.map(s => ({
        id: s.code ? s.code.toLowerCase() : (s.id ? s.id.replace('sub_', '') : 'toan'),
        name: s.name,
        icon: iconMap[s.code] || s.icon || '📚'
      }));
    }
    return DEFAULT_SUBJECTS;
  }
  addSubject(subject) {
    this.state.subjects.push(subject);
    this.save();
  }
  updateSubject(id, updatedData) {
    if (!this.state.subjects) return;
    const idx = this.state.subjects.findIndex(s => s.id === id);
    if (idx !== -1) {
      this.state.subjects[idx] = { ...this.state.subjects[idx], ...updatedData };
      this.save();
    }
  }
  deleteSubject(id) {
    if (!this.state.subjects) return;
    this.state.subjects = this.state.subjects.filter(s => s.id !== id);
    this.save();
  }

  getTeachers() {
    if (!this.state.teachers) this.state.teachers = [];
    return this.state.teachers;
  }
  addTeacher(teacher, skipSave = false) {
    if (!this.state.teachers) this.state.teachers = [];
    const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/\s+/g, ' ').trim();
    const tCode = teacher.code ? String(teacher.code).trim().toUpperCase() : '';
    const tName = norm(teacher.name);
    const existingIdx = this.state.teachers.findIndex(t => {
      if (tCode && t.code && String(t.code).trim().toUpperCase() === tCode) return true;
      if (tName && norm(t.name) === tName) return true;
      return false;
    });
    if (existingIdx !== -1) {
      this.state.teachers[existingIdx] = { ...this.state.teachers[existingIdx], ...teacher };
    } else {
      this.state.teachers.push(teacher);
    }
    if (!skipSave) {
      this.cleanupDuplicateTeachers();
      this.save();
      this.syncAllUsersFromEntities();
    }
  }
  updateTeacher(id, updatedData, skipSave = false) {
    const idx = this.state.teachers.findIndex(t => t.id === id);
    if (idx !== -1) {
      this.state.teachers[idx] = { ...this.state.teachers[idx], ...updatedData };
      if (!skipSave) {
        this.cleanupDuplicateTeachers();
        this.save();
        this.syncAllUsersFromEntities();
      }
    }
  }

  getStudents() { return this.state.students || []; }
  addStudent(student) {
    if (!this.state.students) this.state.students = [];
    const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/\s+/g, ' ').trim();
    const sId = student.id ? String(student.id).trim().toUpperCase() : '';
    const sCode = (student.studentCode || student.code) ? String(student.studentCode || student.code).trim().toUpperCase() : '';
    const sName = norm(student.name);
    const sClass = String(student.classId || student.className || student.class || '').replace(/^Lớp\s*/i, '').trim().toUpperCase();
    const sDob = String(student.dob || '').trim();

    const existingIdx = this.state.students.findIndex(s => {
      if (sId && s.id && String(s.id).trim().toUpperCase() === sId) return true;
      if (sCode && (s.studentCode || s.code) && String(s.studentCode || s.code).trim().toUpperCase() === sCode) return true;
      if (sName && sDob && s.dob && norm(s.name) === sName && String(s.dob).trim() === sDob && String(s.classId || s.className || s.class || '').replace(/^Lớp\s*/i, '').trim().toUpperCase() === sClass) return true;
      return false;
    });
    if (existingIdx !== -1) {
      this.state.students[existingIdx] = { ...this.state.students[existingIdx], ...student };
    } else {
      this.state.students.push(student);
    }
  }
  updateStudent(id, updatedData, skipSave = false) {
    const idx = this.state.students.findIndex(s => s.id === id);
    if (idx !== -1) {
      this.state.students[idx] = { ...this.state.students[idx], ...updatedData };
      this.syncAllUsersFromEntities();
      if (!skipSave) this.save();
    }
  }

  deleteStudent(id) {
    const sId = String(id);
    if (this.state.students) {
      this.state.students = this.state.students.filter(s => String(s.id) !== sId);
    }
    if (this.state.parents) {
      this.state.parents = this.state.parents.filter(p => String(p.studentId) !== sId);
    }
    if (this.state.users) {
      this.state.users = this.state.users.filter(u => String(u.id) !== sId && String(u.id) !== `s_${sId}` && String(u.refId) !== sId);
    }
    this.syncAllUsersFromEntities();
    this._saveAfterExplicitDelete(true);
  }

  deleteStudentsBatch(ids) {
    const idSet = new Set(ids.map(id => String(id)));
    if (this.state.students) {
      this.state.students = this.state.students.filter(s => !idSet.has(String(s.id)));
    }
    if (this.state.parents) {
      this.state.parents = this.state.parents.filter(p => !idSet.has(String(p.studentId)));
    }
    if (this.state.users) {
      this.state.users = this.state.users.filter(u => !idSet.has(String(u.id)) && !idSet.has(String(u.refId)));
    }
    this.syncAllUsersFromEntities();
    this._saveAfterExplicitDelete(true);
  }

  getParents() { return this.state.parents || []; }
  addParent(parent) {
    if (!this.state.parents) this.state.parents = [];
    this.state.parents.push(parent);
    this.save();
    this.syncAllUsersFromEntities();
  }
  updateParent(id, updatedData) {
    if (!this.state.parents) this.state.parents = [];
    const idx = this.state.parents.findIndex(p => p.id === id);
    if (idx !== -1) {
      this.state.parents[idx] = { ...this.state.parents[idx], ...updatedData };
      this.save();
      this.syncAllUsersFromEntities();
    }
  }

  getDeletedChapterIds() {
    if (!this.state.deletedChapterIds) this.state.deletedChapterIds = [];
    return new Set(this.state.deletedChapterIds);
  }

  getDeletedLessonIds() {
    if (!this.state.deletedLessonIds) this.state.deletedLessonIds = [];
    return new Set(this.state.deletedLessonIds);
  }

  getChapters() {
    if (!this.state.chapters) {
      const defChaps = (typeof DEFAULT_CHAPTERS !== 'undefined') ? DEFAULT_CHAPTERS : [];
      this.state.chapters = JSON.parse(JSON.stringify(defChaps));
    }
        const deleted = this.getDeletedChapterIds();
    const defChaps = (typeof DEFAULT_CHAPTERS !== 'undefined') ? DEFAULT_CHAPTERS : [];
    const defChapsMap = new Map(defChaps.map(dc => [dc.id, dc]));
    const existingIds = new Set(this.state.chapters.map(c => c.id));
    defChaps.forEach(dc => {
      if (!existingIds.has(dc.id) && !deleted.has(dc.id)) {
        this.state.chapters.push(dc);
        existingIds.add(dc.id);
      }
    });

    // Tự động đồng bộ chuẩn hóa tên chương mặc định KNTT
    this.state.chapters.forEach(c => {
      if (defChapsMap.has(c.id)) {
        const standard = defChapsMap.get(c.id);
        if (standard.title && c.title !== standard.title && !c.customUserEdited) {
          c.title = standard.title;
          c.grade = standard.grade;
        }
      }
    });

    return this.state.chapters
      .filter(c => !deleted.has(c.id))
      .map(c => {
        const g = c.grade ? parseInt(c.grade, 10) : 6;
        return { ...c, grade: g };
      });
  }

  addChapter(chapter) {
    if (!this.state.chapters) this.state.chapters = [];
    if (!this.state.deletedChapterIds) this.state.deletedChapterIds = [];
    this.state.deletedChapterIds = this.state.deletedChapterIds.filter(id => id !== chapter.id);
    chapter.grade = parseInt(chapter.grade || 6, 10);
    this.state.chapters.push(chapter);
    this.save();
  }

  updateChapter(id, updatedData) {
    if (!this.state.chapters) return;
    const idx = this.state.chapters.findIndex(c => c.id === id);
    if (idx !== -1) {
      if (updatedData.grade) updatedData.grade = parseInt(updatedData.grade, 10) || 6;
      this.state.chapters[idx] = { ...this.state.chapters[idx], ...updatedData };
      this.save();
    }
  }

  deleteChapter(id) {
    if (!this.state.chapters) this.state.chapters = [];
    if (!this.state.deletedChapterIds) this.state.deletedChapterIds = [];
    if (!this.state.deletedChapterIds.includes(id)) {
      this.state.deletedChapterIds.push(id);
    }
    this.state.chapters = this.state.chapters.filter(c => c.id !== id);

    // Cascade delete: xóa kèm tất cả các bài học thuộc chương này
    if (!this.state.lessons) {
      const defLess = (typeof DEFAULT_LESSONS !== 'undefined') ? DEFAULT_LESSONS : [];
      this.state.lessons = JSON.parse(JSON.stringify(defLess));
    }
    if (!this.state.deletedLessonIds) this.state.deletedLessonIds = [];
    
    const lessonsInChap = this.state.lessons.filter(l => l.chapterId === id);
    lessonsInChap.forEach(l => {
      if (!this.state.deletedLessonIds.includes(l.id)) {
        this.state.deletedLessonIds.push(l.id);
      }
    });
    this.state.lessons = this.state.lessons.filter(l => l.chapterId !== id);

    this.save();
  }

  getLessons() {
    const chaps = this.getChapters();
    const chapGradeMap = {};
    chaps.forEach(c => { chapGradeMap[c.id] = parseInt(c.grade || 6, 10); });

    if (!this.state.lessons) {
      const defLess = (typeof DEFAULT_LESSONS !== 'undefined') ? DEFAULT_LESSONS : [];
      this.state.lessons = JSON.parse(JSON.stringify(defLess));
    }
        const deleted = this.getDeletedLessonIds();
    const defLess = (typeof DEFAULT_LESSONS !== 'undefined') ? DEFAULT_LESSONS : [];
    const defLessMap = new Map(defLess.map(dl => [dl.id, dl]));
    const existingIds = new Set(this.state.lessons.map(l => l.id));
    defLess.forEach(dl => {
      if (!existingIds.has(dl.id) && !deleted.has(dl.id)) {
        this.state.lessons.push(dl);
        existingIds.add(dl.id);
      }
    });

    // Tự động đồng bộ chuẩn hóa tên bài học mặc định KNTT nếu phiên bản cũ lưu sai
    this.state.lessons.forEach(l => {
      if (defLessMap.has(l.id)) {
        const standard = defLessMap.get(l.id);
        if (standard.title && l.title !== standard.title && !l.customUserEdited) {
          l.title = standard.title;
          l.chapterId = standard.chapterId;
          l.grade = standard.grade;
        }
      }
    });

    return this.state.lessons
      .filter(l => !deleted.has(l.id))
      .map(l => {
        const g = l.grade ? parseInt(l.grade, 10) : (chapGradeMap[l.chapterId] || 6);
        return { ...l, grade: g };
      });
  }

  addLesson(lesson) {
    if (!this.state.lessons) this.state.lessons = [];
    if (!this.state.deletedLessonIds) this.state.deletedLessonIds = [];
    this.state.deletedLessonIds = this.state.deletedLessonIds.filter(id => id !== lesson.id);
    if (!lesson.grade && lesson.chapterId) {
      const chaps = this.getChapters();
      const ch = chaps.find(c => c.id === lesson.chapterId);
      lesson.grade = ch ? (ch.grade || 6) : 6;
    }
    lesson.grade = parseInt(lesson.grade || 6, 10);
    this.state.lessons.push(lesson);
    this.save();
  }

  updateLesson(id, updatedData) {
    if (!this.state.lessons) return;
    const idx = this.state.lessons.findIndex(l => l.id === id);
    if (idx !== -1) {
      if (updatedData.grade) updatedData.grade = parseInt(updatedData.grade, 10) || 6;
      this.state.lessons[idx] = { ...this.state.lessons[idx], ...updatedData };
      this.save();
    }
  }

  deleteLesson(id) {
    if (!this.state.lessons) this.state.lessons = [];
    if (!this.state.deletedLessonIds) this.state.deletedLessonIds = [];
    if (!this.state.deletedLessonIds.includes(id)) {
      this.state.deletedLessonIds.push(id);
    }
    this.state.lessons = this.state.lessons.filter(l => l.id !== id);
    this.save();
  }

  getQuestions() {
    const qs = this.state.questions || [];
    const defMap = {};
    if (typeof DEFAULT_QUESTIONS !== "undefined") { DEFAULT_QUESTIONS.forEach(dq => { defMap[dq.id] = dq; }); }
    return qs.map(q => {
      if ((!q.topic && !q.chapter) || !q.grade) {
        const def = defMap[q.id];
        if (def) return Object.assign({}, def, q, { topic: q.topic || def.topic || "", lesson: q.lesson || def.lesson || "", grade: q.grade || def.grade || "" });
      }
      return q;
    });
  }
  addQuestion(question) {
    if (!this.state.questions) this.state.questions = [];
    this.state.questions.push(question);
    this.save();
  }
  updateQuestion(id, updatedData) {
    if (!this.state.questions) return;
    const idx = this.state.questions.findIndex(q => q.id === id);
    if (idx !== -1) {
      this.state.questions[idx] = { ...this.state.questions[idx], ...updatedData };
      this.save();
    }
  }
  deleteQuestion(id) {
    if (!this.state.questions) return;
    this.state.questions = this.state.questions.filter(q => q.id !== id);
    this.save();
  }
  approveQuestion(id) {
    const q = this.state.questions.find(q => q.id === id);
    if (q) {
      q.approved = true;
      this.save();
    }
  }

  getAssignments() { return this.state.assignments || []; }
  addAssignment(assignment) {
    if (!this.state.assignments) this.state.assignments = [];
    this.state.assignments.push(assignment);
    this.save(true);
  }
  updateAssignment(id, updatedData) {
    if (!this.state.assignments) this.state.assignments = [];
    let realId = id;
    let data = updatedData;
    if (typeof id === 'object' && id !== null) {
      data = id;
      realId = data.id;
    }
    if (!realId && data && data.id) realId = data.id;

    const idx = this.state.assignments.findIndex(a => String(a.id) === String(realId));
    if (idx !== -1) {
      this.state.assignments[idx] = { ...this.state.assignments[idx], ...data };
    } else if (data) {
      this.state.assignments.unshift({ ...data, id: realId || ('asm_' + Date.now()) });
    }
    this.save(true);
  }

  getSubmissions() { return this.state.submissions || []; }
  addSubmission(submission, skipSave = false) {
    if (!this.state.submissions) this.state.submissions = [];
    const idx = this.state.submissions.findIndex(s => s.assignmentId === submission.assignmentId && s.studentId === submission.studentId);
    if (idx !== -1) {
      this.state.submissions[idx] = { ...this.state.submissions[idx], ...submission };
    } else {
      this.state.submissions.push(submission);
    }
    if (skipSave) return;
    if (this._getCurrentClientRole() === 'student' && typeof fetch !== 'undefined') {
      this._persistLocalState(this.state);
      fetch('/api/db/submit-assignment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ submission })
      }).then(async (res) => {
        if (res && res.ok) {
          const data = await res.json();
          if (data && data.version) {
            this._lastSyncedVersion = Math.max(this._lastSyncedVersion || 0, data.version);
            this._lastSyncedTime = data.timestamp || Date.now();
            if (this.state) this.state._version = this._lastSyncedVersion;
          }
          this._hasUnsyncedLocalChanges = false;
        } else if (res && (res.status === 404 || res.status === 405)) {
          this.save();
        }
      }).catch(() => { this.save(); });
      return;
    }
    this.save();
  }

  deleteSubmissionById(id) {
    this.state.submissions = this.state.submissions.filter(s => s.id !== id);
    this.save();
  }
  gradeSubmission(id, score, comment, teacherId) {
    const sub = this.state.submissions.find(s => s.id === id);
    if (sub) {
      sub.score = parseFloat(score);
      sub.comment = comment;
      sub.gradedBy = teacherId;
      this.save();
    }
  }

  getExams() { 
    if (!this.state.exams) this.state.exams = [];
    return this.state.exams; 
  }
  addExam(exam) {
    if (!this.state.exams) this.state.exams = [];
    const idx = this.state.exams.findIndex(e => String(e.id) === String(exam.id));
    if (idx !== -1) {
      this.state.exams[idx] = { ...this.state.exams[idx], ...exam };
    } else {
      this.state.exams.unshift(exam);
    }
    this.save(true);
  }
  updateExam(id, updatedData) {
    if (!this.state.exams) this.state.exams = [];
    let realId = id;
    let data = updatedData;
    if (typeof id === 'object' && id !== null) {
      data = id;
      realId = data.id;
    }
    if (!realId && data && data.id) realId = data.id;

    const idx = this.state.exams.findIndex(e => String(e.id) === String(realId));
    if (idx !== -1) {
      this.state.exams[idx] = { ...this.state.exams[idx], ...data };
      this.save(true);
      return true;
    } else if (data) {
      this.state.exams.unshift({ ...data, id: realId || ('exam_' + Date.now()) });
      this.save(true);
      return true;
    }
    return false;
  }

  getExamAttempts() { return this.state.examAttempts || []; }
  async submitStudentExamAttempt(attempt, gradebookUpdate = null) {
    if (!this.state) this.state = {};
    if (!Array.isArray(this.state.examAttempts)) this.state.examAttempts = [];
    if (attempt && typeof attempt === 'object') {
      const aid = attempt.id ? String(attempt.id) : '';
      const idx = aid ? this.state.examAttempts.findIndex(a => a && String(a.id) === aid) : -1;
      if (idx !== -1) this.state.examAttempts[idx] = { ...this.state.examAttempts[idx], ...attempt };
      else this.state.examAttempts.push(attempt);
    }
    if (gradebookUpdate && gradebookUpdate.studentId && gradebookUpdate.subjectId) {
      this.saveGradebookScore(
        gradebookUpdate.studentId,
        gradebookUpdate.classId,
        gradebookUpdate.subjectId,
        gradebookUpdate.scoreType,
        gradebookUpdate.scoreValue,
        gradebookUpdate.examTitle || '',
        true
      );
    }
    this._persistLocalState(this.state);

    if (typeof fetch !== 'undefined') {
      try {
        const res = await fetch('/api/db/submit-exam', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ attempt, gradebookUpdate })
        });
        if (res && res.ok) {
          const data = await res.json();
          if (data && data.version) {
            this._lastSyncedVersion = Math.max(this._lastSyncedVersion || 0, data.version);
            this._lastSyncedTime = data.timestamp || Date.now();
            this.state._version = this._lastSyncedVersion;
            this.state._lastModified = Math.max(this.state._lastModified || 0, this._lastSyncedTime);
          }
          this._hasUnsyncedLocalChanges = false;
          this._persistLocalState(this.state);
          return true;
        }
        if (res && (res.status === 404 || res.status === 405)) {
          return await this.save(true);
        }
      } catch (e) {}
    }
    return await this.save(true);
  }

  addExamAttempt(attempt, skipSave = false) {
    if (!this.state.examAttempts) this.state.examAttempts = [];
    const aid = attempt && attempt.id ? String(attempt.id) : '';
    const idx = aid ? this.state.examAttempts.findIndex(a => a && String(a.id) === aid) : -1;
    if (idx !== -1) this.state.examAttempts[idx] = { ...this.state.examAttempts[idx], ...attempt };
    else this.state.examAttempts.push(attempt);
    if (skipSave) return;
    if (this._getCurrentClientRole() === 'student') {
      return this.submitStudentExamAttempt(attempt, null);
    }
    return this.save();
  }
  
  deleteAssignment(id) {
    const sId = String(id);
    if (!this.state.assignments) this.state.assignments = [];
    this.state.assignments = this.state.assignments.filter(a => String(a.id) !== sId);
    if (!this.state.exams) this.state.exams = [];
    this.state.exams = this.state.exams.filter(e => String(e.id) !== sId);
    if (this.state.submissions) {
      this.state.submissions = this.state.submissions.filter(s => String(s.assignmentId || '') !== sId && String(s.examId || '') !== sId);
    }
    if (this.state.examAttempts) {
      this.state.examAttempts = this.state.examAttempts.filter(a => String(a.examId || '') !== sId && String(a.assignmentId || '') !== sId);
    }
    this._saveAfterExplicitDelete(true);
  }

  deleteExam(id) {
    const sId = String(id);
    if (!this.state.exams) this.state.exams = [];
    this.state.exams = this.state.exams.filter(e => String(e.id) !== sId);
    if (!this.state.assignments) this.state.assignments = [];
    this.state.assignments = this.state.assignments.filter(a => String(a.id) !== sId);
    if (this.state.submissions) {
      this.state.submissions = this.state.submissions.filter(s => String(s.assignmentId || '') !== sId && String(s.examId || '') !== sId);
    }
    if (this.state.examAttempts) {
      this.state.examAttempts = this.state.examAttempts.filter(a => String(a.examId || '') !== sId && String(a.assignmentId || '') !== sId);
    }
    this._saveAfterExplicitDelete(true);
  }

  deleteExamAttempt(examId, studentId) {
    this.state.examAttempts = this.state.examAttempts.filter(att => !(att.examId === examId && att.studentId === studentId));
    this.save();
  }

  getAttendance() { return this.state.attendance || []; }
  saveAttendance(attendanceList) {
    attendanceList.forEach(item => {
      const idx = this.state.attendance.findIndex(a => a.date === item.date && a.studentId === item.studentId);
      if (idx !== -1) {
        this.state.attendance[idx].status = item.status;
      } else {
        this.state.attendance.push(item);
      }
    });
    this.save();
  }

  getMessages() { return this.state.messages || []; }
  addMessage(msg) {
    this.state.messages.push(msg);
    this.save();
  }

  endAcademicYear() {
    const activeYear = this.state.academicYears.find(y => y.current);
    if (!activeYear) return false;

    this.state.students.forEach(student => {
      const cls = this.state.classes.find(c => c.id === student.classId);
      if (cls) {
        const nextGrade = cls.grade + 1;
        if (nextGrade > 9) {
          student.classId = 'GRADUATED';
        } else {
          const suffix = cls.id.replace(/^\d+/, '');
          const targetClassName = nextGrade + suffix;
          const targetClass = this.state.classes.find(c => c.id === targetClassName);
          if (targetClass) {
            student.classId = targetClass.id;
          } else {
            const newCls = { id: targetClassName, grade: nextGrade, room: `Phòng ${nextGrade}01`, homeroomTeacherId: null };
            this.state.classes.push(newCls);
            student.classId = targetClassName;
          }
        }
      }
    });

    const nextYearIndex = this.state.academicYears.findIndex(y => y.id === activeYear.id) + 1;
    if (nextYearIndex < this.state.academicYears.length) {
      this.state.academicYears.forEach((y, idx) => y.current = (idx === nextYearIndex));
    } else {
      const parts = activeYear.id.split('-').map(Number);
      const nextId = `${parts[0] + 1}-${parts[1] + 1}`;
      const nextName = `Năm học ${parts[0] + 1}-${parts[1] + 1}`;
      this.state.academicYears.forEach(y => y.current = false);
      this.state.academicYears.push({ id: nextId, name: nextName, current: true });
    }

    this.save();
    return true;
  }

  getAdminPassword() {
    return this.state.adminPassword || 'admin123';
  }

  setAdminPassword(newPwd) {
    this.state.adminPassword = newPwd;
    this.save();
  }

  getActiveInteractiveTasks() {
    if (!this.state.activeInteractiveTasks) this.state.activeInteractiveTasks = [];
    return this.state.activeInteractiveTasks;
  }

  // --- QUẢN LÝ NHÓM QUYỀN VÀ TÀI KHỎAN PHÂN QUYỀN ---
  getRoleGroups() {
    if (!this.state.roleGroups || !Array.isArray(this.state.roleGroups)) {
      this.state.roleGroups = JSON.parse(JSON.stringify(INITIAL_STATE.roleGroups || []));
      this.save();
    }
    return this.state.roleGroups;
  }

  addRoleGroup(group) {
    const groups = this.getRoleGroups();
    const newGroup = {
      id: group.id || 'group_' + Date.now(),
      name: group.name || 'Nhóm quyền mới',
      description: group.description || '',
      isSystem: false,
      permissions: group.permissions || {}
    };
    groups.push(newGroup);
    this.save();
    return newGroup;
  }

  updateRoleGroup(groupId, updatedData) {
    const groups = this.getRoleGroups();
    const idx = groups.findIndex(g => g.id === groupId);
    if (idx !== -1) {
      groups[idx] = { ...groups[idx], ...updatedData };
      this.save();
      return true;
    }
    return false;
  }

  deleteRoleGroup(groupId) {
    let groups = this.getRoleGroups();
    const group = groups.find(g => g.id === groupId);
    if (group && group.isSystem) {
      return false; // Không thể xóa nhóm hệ thống
    }
    this.state.roleGroups = groups.filter(g => g.id !== groupId);
    this.save();
    return true;
  }

  setUserPassword(userType, userId, newPassword) {
    if (!newPassword || newPassword.trim() === '') return false;
    if (userType === 'admin' || userId === 'admin') {
      this.setAdminPassword(newPassword);
      return true;
    }
    if (userType === 'teacher' || userId.startsWith('gv_')) {
      const teacher = this.state.teachers.find(t => t.id === userId || t.username === userId);
      if (teacher) {
        teacher.password = newPassword;
        this.save();
        return true;
      }
    }
    if (userType === 'student' || userId.startsWith('hs_')) {
      const student = this.state.students.find(s => s.id === userId || s.username === userId);
      if (student) {
        student.password = newPassword;
        this.save();
        return true;
      }
    }
    return false;
  }

  setUserRoleGroup(userId, groupId) {
    const teacher = this.state.teachers.find(t => t.id === userId || t.username === userId);
    if (teacher) {
      teacher.roleGroupId = groupId;
      this.save();
      return true;
    }
    const student = this.state.students.find(s => s.id === userId || s.username === userId);
    if (student) {
      student.roleGroupId = groupId;
      this.save();
      return true;
    }
    return false;
  }

  // =====================================================
  // EXAM MANAGEMENT - NEW METHODS (v2026-07-29)
  // =====================================================

  /** Lấy đề thi theo môn học */
  getExamsBySubject(subjectId) {
    return (this.state.exams || []).filter(e => e.subjectId === subjectId);
  }

  /** Lấy đề thi theo loại (tx / midterm / final) */
  getExamsByType(type, subjectId) {
    return (this.state.exams || []).filter(e =>
      e.examCategory === type && (!subjectId || e.subjectId === subjectId)
    );
  }


  /** Lấy tất cả lượt thi của một đề */
  getExamAttemptsByExam(examId) {
    return (this.state.examAttempts || []).filter(a => a.examId === examId);
  }

  /** Lấy lượt thi của học sinh cụ thể */
  getStudentAttempts(examId, studentId) {
    return (this.state.examAttempts || []).filter(a => a.examId === examId && a.studentId === studentId);
  }

  /** Mở khóa cho học sinh thi lại - xóa tất cả lượt thi cũ */
  unlockStudentRetake(examId, studentId) {
    if (this.state.examAttempts) {
      this.state.examAttempts = this.state.examAttempts.filter(
        a => !(a.examId === examId && a.studentId === studentId)
      );
    }
    // Xóa submission liên quan
    if (this.state.submissions) {
      this.state.submissions = this.state.submissions.filter(
        s => !(String(s.examId || s.assignmentId) === String(examId) && s.studentId === studentId)
      );
    }
    this.save();
    return true;
  }

  /** Ghi nhật ký vi phạm trong phiên thi (kèm ảnh chụp bằng chứng snapshot) */
  addExamViolationLog(examId, studentId, violationType, timestamp, snapshot = null) {
    if (!this.state.examViolationLogs) this.state.examViolationLogs = [];
    const role = this._getCurrentClientRole();
    this.state.examViolationLogs.push({
      id: `viol_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
      examId,
      studentId,
      type: violationType,
      snapshot: (role === 'student') ? null : (snapshot || null),
      timestamp: timestamp || new Date().toISOString()
    });
    if (this.state.examViolationLogs.length > 200) {
      this.state.examViolationLogs = this.state.examViolationLogs.slice(-200);
    }
    if (role === 'student') {
      this._persistLocalState(this.state);
      return;
    }
    this.save();
  }

  /** Lấy nhật ký vi phạm của một phiên thi */
  getExamViolationLogs(examId, studentId) {
    return (this.state.examViolationLogs || []).filter(
      v => v.examId === examId && (!studentId || v.studentId === studentId)
    );
  }

  // =====================================================
  // BẢNG ĐIỂM CHÍNH THỨC GDPT 2018 (TX1-4, GK, CK, TBM)
  // =====================================================
  getGradebook() {
    if (!this.state) this.state = {};
    if (!this.state.gradebook || !Array.isArray(this.state.gradebook)) {
      this.state.gradebook = [];
    }

    const students = this.getStudents ? this.getStudents() : [];
    const subjects = this.getSubjects ? this.getSubjects() : [];
    const byStuSub = new Map();
    this.state.gradebook.forEach(g => {
      if (!g) return;
      byStuSub.set(`${g.studentId}::${g.subjectId}`, g);
    });

    let updated = false;
    students.forEach(st => {
      subjects.forEach(sub => {
        let rec = byStuSub.get(`${st.id}::${sub.id}`);
        if (!rec) {
          rec = this.state.gradebook.find(g => g && g.studentId === st.id && (g.subjectId.includes(sub.id) || sub.id.includes(g.subjectId)));
        }
        if (!rec) {
          rec = {
            id: 'gb_' + st.id + '_' + sub.id,
            studentId: st.id,
            studentName: st.name || st.fullName || ('Học sinh ' + st.id),
            classId: st.classId || '6A',
            subjectId: sub.id,
            tx1: null, tx2: null, tx3: null, tx4: null,
            gk: null, ck: null, tbm: null,
            updatedAt: new Date().toISOString()
          };
          this.state.gradebook.push(rec);
          byStuSub.set(`${st.id}::${sub.id}`, rec);
          updated = true;
        } else {
          if (st.name && rec.studentName !== st.name) { rec.studentName = st.name; updated = true; }
          if (st.classId && rec.classId !== st.classId) { rec.classId = st.classId; updated = true; }
        }
      });
    });

    if (updated) {
      this._persistLocalState(this.state);
    }

    return this.state.gradebook;
  }

  saveGradebookScore(studentId, classId, subjectId, scoreType, scoreValue, examTitle = '', skipSave = false) {
    if (!this.state) this.state = {};
    if (!Array.isArray(this.state.gradebook)) this.state.gradebook = [];
    const gradebook = this.state.gradebook;
    let record = gradebook.find(r => r && r.studentId === studentId && r.subjectId === subjectId);
    
    if (!record) {
      const student = (this.getStudents ? this.getStudents() : []).find(s => s.id === studentId);
      record = {
        id: 'gb_' + studentId + '_' + subjectId,
        studentId: studentId,
        studentName: student?.name || student?.fullName || 'Học sinh ' + studentId,
        classId: classId || student?.classId || '6A',
        subjectId: subjectId,
        tx1: null, tx2: null, tx3: null, tx4: null,
        gk: null, ck: null, tbm: null,
        updatedAt: new Date().toISOString()
      };
      gradebook.push(record);
    }

    const val = parseFloat(scoreValue);
    if (isNaN(val)) return record;

    const typeUpper = (scoreType || 'TX').toUpperCase();

    if (typeUpper.includes('TX') || typeUpper === 'TX1' || typeUpper === 'TX2' || typeUpper === 'TX3' || typeUpper === 'TX4') {
      if (typeUpper === 'TX1') record.tx1 = val;
      else if (typeUpper === 'TX2') record.tx2 = val;
      else if (typeUpper === 'TX3') record.tx3 = val;
      else if (typeUpper === 'TX4') record.tx4 = val;
      else {
        if (record.tx1 === null || record.tx1 === undefined) record.tx1 = val;
        else if (record.tx2 === null || record.tx2 === undefined) record.tx2 = val;
        else if (record.tx3 === null || record.tx3 === undefined) record.tx3 = val;
        else record.tx4 = val;
      }
    } else if (typeUpper.includes('GK') || typeUpper === 'GIUA_KY') {
      record.gk = val;
    } else if (typeUpper.includes('CK') || typeUpper === 'CUOI_KY') {
      record.ck = val;
    } else {
      if (record.tx1 === null) record.tx1 = val;
      else if (record.tx2 === null) record.tx2 = val;
      else if (record.tx3 === null) record.tx3 = val;
      else record.tx4 = val;
    }

    // Calculate TBM
    const txScores = [record.tx1, record.tx2, record.tx3, record.tx4].filter(v => v !== null && v !== undefined && !isNaN(v));
    const txSum = txScores.reduce((a, b) => a + b, 0);
    const txCount = txScores.length;

    let divisor = txCount;
    let sum = txSum;

    if (record.gk !== null && record.gk !== undefined && !isNaN(record.gk)) {
      sum += record.gk * 2;
      divisor += 2;
    }

    if (record.ck !== null && record.ck !== undefined && !isNaN(record.ck)) {
      sum += record.ck * 3;
      divisor += 3;
    }

    if (divisor > 0) {
      record.tbm = Math.round((sum / divisor) * 10) / 10;
    }

    record.updatedAt = new Date().toISOString();
    if (!skipSave && this.save) this.save();
    else this._persistLocalState(this.state);
    return record;
  }

  pushOrUpdateRegularScore(studentId, classId, subjectId, scoreValue) {
    const val = parseFloat(scoreValue);
    if (isNaN(val)) return { success: false, message: 'Điểm số không hợp lệ!' };

    const gradebook = this.getGradebook();
    let record = gradebook.find(r => r.studentId === studentId && r.subjectId === subjectId);

    if (!record) {
      const student = (this.getStudents ? this.getStudents() : []).find(s => s.id === studentId);
      record = {
        id: 'gb_' + studentId + '_' + subjectId,
        studentId: studentId,
        studentName: student?.name || student?.fullName || 'Học sinh ' + studentId,
        classId: classId || student?.classId || '6A',
        subjectId: subjectId,
        tx1: null, tx2: null, tx3: null, tx4: null,
        gk: null, ck: null, tbm: null,
        updatedAt: new Date().toISOString()
      };
      gradebook.push(record);
    }

    const txSlots = ['tx1', 'tx2', 'tx3', 'tx4'];
    let emptySlot = txSlots.find(slot => record[slot] === null || record[slot] === undefined || isNaN(record[slot]));

    let resultInfo = {};

    if (emptySlot) {
      // Still has empty regular score slot -> Fill empty slot
      record[emptySlot] = val;
      resultInfo = {
        action: 'added',
        slotName: emptySlot.toUpperCase(),
        newScore: val,
        message: `Đã nhập điểm ${val} vào cột ${emptySlot.toUpperCase()}`
      };
    } else {
      // All 4 regular score slots are FULL (tx1, tx2, tx3, tx4)
      // Find lowest existing score
      const existingScores = txSlots.map(s => ({ slot: s, val: parseFloat(record[s]) }));
      existingScores.sort((a, b) => a.val - b.val);
      const lowestItem = existingScores[0];

      if (val > lowestItem.val) {
        // Replace the lowest score!
        const oldVal = lowestItem.val;
        record[lowestItem.slot] = val;
        resultInfo = {
          action: 'replaced',
          slotName: lowestItem.slot.toUpperCase(),
          oldScore: oldVal,
          newScore: val,
          message: `Đã thay thế điểm thấp nhất (${oldVal} ➔ ${val}) tại cột ${lowestItem.slot.toUpperCase()}`
        };
      } else {
        resultInfo = {
          action: 'ignored',
          slotName: lowestItem.slot.toUpperCase(),
          lowestScore: lowestItem.val,
          newScore: val,
          message: `Điểm mới (${val}) không cao hơn điểm thấp nhất hiện có (${lowestItem.val}). Đã giữ nguyên cột ${lowestItem.slot.toUpperCase()}.`
        };
      }
    }

    // Recalculate TBM
    const txScores = [record.tx1, record.tx2, record.tx3, record.tx4].filter(v => v !== null && v !== undefined && !isNaN(v));
    const txSum = txScores.reduce((a, b) => a + b, 0);
    const txCount = txScores.length;
    let divisor = txCount;
    let sum = txSum;
    if (record.gk !== null && record.gk !== undefined) { sum += record.gk * 2; divisor += 2; }
    if (record.ck !== null && record.ck !== undefined) { sum += record.ck * 3; divisor += 3; }
    record.tbm = divisor > 0 ? (Math.round((sum / divisor) * 10) / 10) : null;
    record.updatedAt = new Date().toISOString();

    if (this.save) this.save();
    return { success: true, ...resultInfo, record: record };
  }


  // =========================================================================
  // KHO CÔNG CỤ & GAME GIẢNG DẠY DÙNG CHUNG (TEACHING TOOLS & GAMES REPOSITORY)
  // =========================================================================
  getTeachingTools() {
    if (!this.state) this.state = {};
    if (!Array.isArray(this.state.teachingTools)) this.state.teachingTools = [];
    return this.state.teachingTools;
  }

  getTeachingToolById(id) {
    return this.getTeachingTools().find(t => t.id === id) || null;
  }

  addTeachingTool(tool) {
    if (!tool) return null;
    if (!this.state) this.state = {};
    if (!Array.isArray(this.state.teachingTools)) this.state.teachingTools = [];

    if (!tool.id) tool.id = 'tool_' + Date.now();
    if (!tool.createdAt) tool.createdAt = new Date().toISOString();
    tool.updatedAt = new Date().toISOString();
    if (tool.isShared === undefined) tool.isShared = true;
    if (tool.playCount === undefined) tool.playCount = 0;

    const existingIdx = this.state.teachingTools.findIndex(t => t.id === tool.id);
    if (existingIdx !== -1) {
      this.state.teachingTools[existingIdx] = { ...this.state.teachingTools[existingIdx], ...tool };
    } else {
      this.state.teachingTools.unshift(tool);
    }

    if (this.save) this.save();
    return tool;
  }

  updateTeachingTool(id, updateData) {
    if (!this.state) this.state = {};
    if (!Array.isArray(this.state.teachingTools)) this.state.teachingTools = [];
    const idx = this.state.teachingTools.findIndex(t => t.id === id);
    if (idx !== -1) {
      this.state.teachingTools[idx] = {
        ...this.state.teachingTools[idx],
        ...updateData,
        updatedAt: new Date().toISOString()
      };
      if (this.save) this.save();
      return this.state.teachingTools[idx];
    }
    return null;
  }

  deleteTeachingTool(id) {
    if (!this.state) this.state = {};
    if (!Array.isArray(this.state.teachingTools)) this.state.teachingTools = [];
    const initialLen = this.state.teachingTools.length;
    this.state.teachingTools = this.state.teachingTools.filter(t => String(t.id) !== String(id));
    if (this.state.teachingTools.length !== initialLen) {
      if (this.save) this.save();
      return true;
    }
    return false;
  }

  // =========================================================================
  // 🌟 QUẢN LÝ SỔ LIÊN LẠC & TIN NHẮN PHỤ HUYNH (MESSAGES)
  // =========================================================================
  getMessages() {
    if (!this.state) this.state = {};
    if (!Array.isArray(this.state.messages)) {
      this.state.messages = [];
    }
    return this.state.messages;
  }

  addMessage(msg) {
    if (!this.state) this.state = {};
    if (!Array.isArray(this.state.messages)) this.state.messages = [];
    const newMsg = {
      id: msg.id || ('msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4)),
      createdAt: msg.createdAt || Date.now(),
      read: false,
      ...msg
    };
    this.state.messages.unshift(newMsg);
    if (this.save) this.save();
    return newMsg;
  }

  deleteMessage(id) {
    if (!this.state || !Array.isArray(this.state.messages)) return false;
    const prevLen = this.state.messages.length;
    this.state.messages = this.state.messages.filter(m => String(m.id) !== String(id));
    if (this.state.messages.length !== prevLen) {
      if (this.save) this.save();
      return true;
    }
    return false;
  }

  markMessageRead(id) {
    if (!this.state || !Array.isArray(this.state.messages)) return false;
    const msg = this.state.messages.find(m => String(m.id) === String(id));
    if (msg) {
      msg.read = true;
      if (this.save) this.save();
      return true;
    }
    return false;
  }

  // =========================================================================
  // 🌟 QUẢN LÝ TÀI KHOẢN PHỤ HUYNH TỰ ĐỘNG
  // =========================================================================
  autoGenerateParentAccounts(skipSave = false) {
    if (!this.state) this.state = {};
    if (!Array.isArray(this.state.parents)) this.state.parents = [];
    const students = this.getStudents ? this.getStudents() : (this.state.students || []);
    let countAdded = 0;

    students.forEach(st => {
      const phone = st.parentPhone || st.phone || ('0905' + String(st.id || '').replace(/[^0-9]/g, '').padStart(6, '0'));
      const existing = this.state.parents.find(p => p.phone === phone || p.studentId === st.id);
      if (!existing) {
        this.state.parents.push({
          id: (st.id || 'hs') + '_parent',
          name: st.parentName || ('Phụ huynh em ' + (st.name || 'Học sinh')),
          phone: phone,
          studentId: st.id,
          studentName: st.name,
          classId: st.classId || '6A',
          password: '123456',
          role: 'parent',
          createdAt: Date.now()
        });
        countAdded++;
      }
    });

    if (!skipSave && countAdded > 0 && this.save) this.save();
    return countAdded;
  }

  // =========================================================================
  // 🌟 LỊCH SỬ SAO LƯU & CẬP NHẬT CSDL PHỤ TRỢ
  // =========================================================================
  getBackupHistory() {
    if (!this.state) this.state = {};
    if (!Array.isArray(this.state.backupHistory)) {
      this.state.backupHistory = [
        { id: 'bk_1', name: 'Bản sao lưu CSDL Hệ thống Chuẩn GDPT 2018', timestamp: Date.now() - 86400000 * 3, size: '2.4 MB', type: 'auto' }
      ];
    }
    return this.state.backupHistory;
  }

  addBackupHistory(item) {
    if (!this.state) this.state = {};
    if (!Array.isArray(this.state.backupHistory)) this.state.backupHistory = [];
    this.state.backupHistory.unshift({
      id: 'bk_' + Date.now(),
      timestamp: Date.now(),
      ...item
    });
    if (this.save) this.save();
  }

  updateStudentScore(scoreObj) {
    return this.addOrUpdateGrade ? this.addOrUpdateGrade(scoreObj) : null;
  }

  addStudentScore(scoreObj) {
    return this.addOrUpdateGrade ? this.addOrUpdateGrade(scoreObj) : null;
  }

  /** Trả về danh sách lớp thực tế đã chuẩn hóa (lọc theo khối tùy chọn). */
  getNormalizedClasses(gradeFilter = null) {
    return LMSClassHelper.collectClasses(this, gradeFilter, true);
  }

  /** Trả về danh sách học sinh thực tế thuộc lớp classId (chuẩn hóa ID/tên lớp). */
  getStudentsByClass(classId) {
    return LMSClassHelper.getStudentsByClass(this, classId);
  }

  updateClass(classObjOrId, patchObj = null) {
    if (!this.state) this.state = {};
    if (!Array.isArray(this.state.classesList)) this.state.classesList = [];
    const patch = (patchObj && typeof patchObj === 'object')
      ? { ...patchObj }
      : (classObjOrId && typeof classObjOrId === 'object' ? { ...classObjOrId } : null);
    if (!patch) return null;
    const targetId = (patchObj && typeof classObjOrId !== 'object')
      ? String(classObjOrId)
      : String(patch.id || patch.name || '');
    const normTarget = targetId.replace(/^Lớp\s*/i, '').replace(/^cls_/i, '').trim().toUpperCase();
    const idx = this.state.classesList.findIndex(c => {
      if (!c) return false;
      const cid = String(c.id || '').trim();
      const cname = String(c.name || '').trim().toUpperCase();
      return cid === targetId || String(c.name || '').trim() === targetId || (normTarget && cname === normTarget);
    });
    if (idx !== -1) {
      const updated = { ...this.state.classesList[idx], ...patch, _userCreated: true };
      if (updated.grade && !String(updated.grade).startsWith('Khối')) {
        const gm = String(updated.grade).match(/\d+/);
        if (gm) updated.grade = 'Khối ' + gm[0];
      }
      this.state.classesList[idx] = updated;
      if (Array.isArray(this.state.classes)) {
        const cIdx = this.state.classes.findIndex(c => String(c.id || '').toUpperCase() === String(updated.name || '').toUpperCase() || String(c.name || '').toUpperCase() === String(updated.name || '').toUpperCase());
        const shortGrade = parseInt(String(updated.grade).replace(/\D/g, ''), 10) || 6;
        if (cIdx !== -1) {
          this.state.classes[cIdx] = { ...this.state.classes[cIdx], id: updated.name, name: updated.name, grade: shortGrade, homeroomTeacher: updated.homeroomTeacher || 'Chưa phân công', _userCreated: true };
        }
      }
      this.state._demoClassesCleanedV2 = true;
      if (this.save) this.save(true);
      return this.state.classesList[idx];
    }
    return null;
  }

}

if (typeof window !== 'undefined') {
  window.db = new LMSDatabase();
  window.lmsDb = window.db;
} else {
  globalThis.db = new LMSDatabase();
}

