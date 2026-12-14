'use strict';

/**
 * Shared central database sanitization, anti-wipe protection, gradebook math,
 * and proctoring serialization helpers used by both standalone server.js and
 * Netlify Functions.
 */

function serverHasCoreData(st) {
  if (!st || typeof st !== 'object') return false;
  const keys = [
    'teachers', 'students', 'classesList', 'classes',
    'exams', 'assignments', 'questions', 'uploadedFiles',
    'submissions', 'examAttempts', 'teachingTools'
  ];
  return keys.some(k => Array.isArray(st[k]) && st[k].length > 0);
}

function sanitizeAndDeduplicate(db) {
  if (!db || typeof db !== 'object') return db;
  const norm = (s) => String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

  // 1. Khử trùng lặp Lớp học (Classes)
  const rawClasses = (Array.isArray(db.classesList) && db.classesList.length > 0)
    ? db.classesList
    : (Array.isArray(db.classes) ? db.classes : []);
  if (rawClasses.length > 0) {
    const cMap = new Map();
    rawClasses.forEach(c => {
      if (!c) return;
      const rawName = String(c.name || c.id || '').replace(/^Lớp\s*/i, '').trim();
      const nKey = rawName.toUpperCase();
      if (!nKey) return;
      let gradeNum = '6';
      const m = nKey.match(/\d+/);
      if (m) gradeNum = m[0];
      else if (c.grade) {
        const gm = String(c.grade).match(/\d+/);
        if (gm) gradeNum = gm[0];
      }
      const homeroom = (c.homeroomTeacher && c.homeroomTeacher !== 'Chưa phân công') ? c.homeroomTeacher : null;
      if (!cMap.has(nKey)) {
        cMap.set(nKey, {
          id: nKey,
          name: rawName,
          grade: 'Khối ' + gradeNum,
          homeroomTeacher: homeroom || 'Chưa phân công',
          _userCreated: c._userCreated !== false
        });
      } else {
        const ex = cMap.get(nKey);
        if ((!ex.homeroomTeacher || ex.homeroomTeacher === 'Chưa phân công') && homeroom) {
          ex.homeroomTeacher = homeroom;
        }
        if (c._userCreated !== false) ex._userCreated = true;
      }
    });
    const sorted = Array.from(cMap.values()).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    db.classesList = sorted;
    db.classes = sorted.map(c => ({
      id: c.name,
      name: c.name,
      grade: parseInt(String(c.grade).replace(/\D/g, ''), 10) || 6,
      homeroomTeacher: c.homeroomTeacher || 'Chưa phân công',
      _userCreated: c._userCreated !== false
    }));
  }

  // 2. Khử trùng lặp Giáo viên (Teachers)
  if (Array.isArray(db.teachers) && db.teachers.length > 0) {
    const tMap = new Map();
    db.teachers.forEach(t => {
      if (!t || !t.name) return;
      const nName = norm(t.name);
      if (!nName) return;
      const code = t.code ? String(t.code).trim().toUpperCase() : '';
      const key = code ? ('code:' + code) : ('name:' + nName);
      if (!tMap.has(key)) {
        const subList = Array.isArray(t.subjects) && t.subjects.length > 0 ? t.subjects : (t.subjectId ? [t.subjectId] : []);
        const classList = Array.isArray(t.classes) ? t.classes : [];
        tMap.set(key, { ...t, subjects: subList, classes: classList });
      } else {
        const ex = tMap.get(key);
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
    db.teachers = Array.from(tMap.values());
  }

  // 3. Khử trùng lặp Học sinh (Students)
  if (Array.isArray(db.students) && db.students.length > 0) {
    const sMap = new Map();
    db.students.forEach((s, idx) => {
      if (!s || !s.name) return;
      const nName = norm(s.name);
      const cClass = String(s.classId || s.className || s.class || '').replace(/^Lớp\s*/i, '').trim().toUpperCase();
      const code = (s.studentCode || s.code) ? String(s.studentCode || s.code).trim().toUpperCase() : '';
      const sid = s.id ? String(s.id).trim().toUpperCase() : '';
      const sDob = s.dob ? String(s.dob).trim() : '';

      let key = '';
      if (code) key = 'code:' + code;
      else if (sid) key = 'id:' + sid;
      else if (sDob) key = 'ncd:' + nName + '_' + cClass + '_' + sDob;
      else key = 'raw_' + idx;

      if (!sMap.has(key)) {
        sMap.set(key, s);
      } else {
        const ex = sMap.get(key);
        if (!ex.studentCode && code) ex.studentCode = code;
        if (!ex.code && code) ex.code = code;
        if (!ex.dob && s.dob) ex.dob = s.dob;
        if (!ex.gender && s.gender) ex.gender = s.gender;
        if (!ex.phone && s.phone) ex.phone = s.phone;
        if (!ex.parentPhone && s.parentPhone) ex.parentPhone = s.parentPhone;
      }
    });
    db.students = Array.from(sMap.values());
  }

  // 4. Năm học (Academic Years)
  if (Array.isArray(db.academicYears) && db.academicYears.length > 0) {
    const yMap = new Map();
    db.academicYears.forEach(y => {
      if (!y) return;
      const rawId = String(y.id || '').replace('year_', '').replace('_', '-').trim();
      if (!rawId) return;
      if (!yMap.has(rawId)) {
        yMap.set(rawId, {
          id: rawId,
          name: y.name || ('Năm học ' + rawId),
          current: !!(y.current || y.isCurrent),
          isCurrent: !!(y.current || y.isCurrent)
        });
      }
    });
    if (!yMap.has('2026-2027')) yMap.set('2026-2027', { id: '2026-2027', name: 'Năm học 2026-2027', current: true, isCurrent: true });
    if (!yMap.has('2025-2026')) yMap.set('2025-2026', { id: '2025-2026', name: 'Năm học 2025-2026', current: false, isCurrent: false });
    db.academicYears = Array.from(yMap.values());
    if (db.selectedSchoolYear) {
      db.selectedSchoolYear = String(db.selectedSchoolYear).replace('year_', '').replace('_', '-').trim();
    }
  }

  return db;
}

function applyServerGradebookUpdate(dbObj, upd) {
  if (!dbObj || !upd || !upd.studentId || !upd.subjectId) return null;
  const val = parseFloat(upd.scoreValue);
  if (isNaN(val)) return null;
  if (!Array.isArray(dbObj.gradebook)) dbObj.gradebook = [];
  const sid = String(upd.studentId);
  const subId = String(upd.subjectId);
  let record = dbObj.gradebook.find(r => r && String(r.studentId) === sid && String(r.subjectId) === subId);
  if (!record) {
    const stu = Array.isArray(dbObj.students) ? dbObj.students.find(s => s && String(s.id) === sid) : null;
    record = {
      id: 'gb_' + sid + '_' + subId,
      studentId: sid,
      studentName: upd.studentName || (stu && (stu.name || stu.fullName)) || ('Học sinh ' + sid),
      classId: upd.classId || (stu && stu.classId) || '',
      subjectId: subId,
      tx1: null, tx2: null, tx3: null, tx4: null,
      gk: null, ck: null, tbm: null,
      updatedAt: new Date().toISOString()
    };
    dbObj.gradebook.push(record);
  }
  const typeUpper = String(upd.scoreType || 'TX').toUpperCase();
  if (typeUpper === 'TX1') record.tx1 = val;
  else if (typeUpper === 'TX2') record.tx2 = val;
  else if (typeUpper === 'TX3') record.tx3 = val;
  else if (typeUpper === 'TX4') record.tx4 = val;
  else if (typeUpper.includes('TX')) {
    if (record.tx1 === null || record.tx1 === undefined) record.tx1 = val;
    else if (record.tx2 === null || record.tx2 === undefined) record.tx2 = val;
    else if (record.tx3 === null || record.tx3 === undefined) record.tx3 = val;
    else record.tx4 = val;
  } else if (typeUpper.includes('GK') || typeUpper === 'GIUA_KY') {
    record.gk = val;
  } else if (typeUpper.includes('CK') || typeUpper === 'CUOI_KY') {
    record.ck = val;
  } else {
    if (record.tx1 === null || record.tx1 === undefined) record.tx1 = val;
    else if (record.tx2 === null || record.tx2 === undefined) record.tx2 = val;
    else if (record.tx3 === null || record.tx3 === undefined) record.tx3 = val;
    else record.tx4 = val;
  }
  const txScores = [record.tx1, record.tx2, record.tx3, record.tx4].filter(v => v !== null && v !== undefined && !isNaN(v));
  let divisor = txScores.length;
  let sum = txScores.reduce((a, b) => a + b, 0);
  if (record.gk !== null && record.gk !== undefined && !isNaN(record.gk)) {
    sum += record.gk * 2;
    divisor += 2;
  }
  if (record.ck !== null && record.ck !== undefined && !isNaN(record.ck)) {
    sum += record.ck * 3;
    divisor += 3;
  }
  if (divisor > 0) record.tbm = Math.round((sum / divisor) * 10) / 10;
  record.updatedAt = new Date().toISOString();
  return record;
}

function getCoreCounts(st) {
  return {
    teachers: Array.isArray(st?.teachers) ? st.teachers.length : 0,
    students: Array.isArray(st?.students) ? st.students.length : 0,
    classes: (Array.isArray(st?.classesList) && st.classesList.length > 0)
      ? st.classesList.length
      : (Array.isArray(st?.classes) ? st.classes.length : 0),
    exams: Array.isArray(st?.exams) ? st.exams.length : 0
  };
}

function validateSaveGuard(currentState, dbVersion, lastModified, incomingState) {
  const curCounts = getCoreCounts(currentState);
  const incCounts = getCoreCounts(incomingState);
  const hasNewerClear = !!(incomingState && incomingState._clearedAt && incomingState._clearedAt >= lastModified);
  const isStaleVersion = (!incomingState || !incomingState._version || Number(incomingState._version) < dbVersion);
  const hasExplicitOverride = !!(incomingState && (incomingState._importedAt || incomingState._restoredAt || incomingState._forceOverwrite || incomingState._allowEmptyServerSave));
  const dropsCollectionToZero = (
    (curCounts.students > 0 && incCounts.students === 0) ||
    (curCounts.classes > 0 && incCounts.classes === 0) ||
    (curCounts.teachers > 0 && incCounts.teachers === 0) ||
    (curCounts.exams > 0 && incCounts.exams === 0)
  );
  const massDropWithoutFlag = (
    !hasExplicitOverride && (
      (curCounts.students >= 5 && incCounts.students === 0) ||
      (curCounts.classes >= 2 && incCounts.classes === 0)
    )
  );

  const blocked = !!(serverHasCoreData(currentState) && !hasNewerClear && (
    (!serverHasCoreData(incomingState) && !(incomingState && incomingState._allowEmptyServerSave)) ||
    (isStaleVersion && !hasExplicitOverride && dropsCollectionToZero) ||
    massDropWithoutFlag
  ));

  return { blocked, curCounts, incCounts };
}

function clearCoreStateFields(stateObj) {
  if (!stateObj || typeof stateObj !== 'object') return stateObj;
  stateObj.teachers = [];
  stateObj.students = [];
  stateObj.classes = [];
  stateObj.classesList = [];
  stateObj.parents = [];
  stateObj.submissions = [];
  stateObj.examAttempts = [];
  stateObj.examViolationLogs = [];
  stateObj.attendance = [];
  stateObj.recycleBin = [];
  stateObj.users = [
    { id: 'usr_admin', name: 'Quản trị viên hệ thống', username: 'admin', groupId: 'admin', status: 'active' }
  ];
  stateObj._clearedAt = Date.now();
  return stateObj;
}

function sanitizeFilename(str) {
  return (str || 'file')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/_+/g, '_');
}

function getRecommendedProctorIntervals(studentCount, opts = {}) {
  const n = Number(studentCount) || 0;
  const forceDisableSSE = !!opts.disableStudentSSE;
  if (n > 600) return { heartbeatMs: 14000, dualCamMs: 6500, snapshotEveryNBeats: 3, disableStudentSSE: true };
  if (n > 150) return { heartbeatMs: 9000, dualCamMs: 4500, snapshotEveryNBeats: 3, disableStudentSSE: forceDisableSSE };
  return { heartbeatMs: forceDisableSSE ? 7000 : 5000, dualCamMs: forceDisableSSE ? 3500 : 2500, snapshotEveryNBeats: 4, disableStudentSSE: forceDisableSSE };
}

function decodeBase64DataUrl(dataUrl) {
  const s = String(dataUrl || '');
  const m = s.match(/^data:([^;]+);base64,(.+)$/);
  if (!m) return null;
  return { mimeType: m[1], buffer: Buffer.from(m[2], 'base64') };
}

function parseBaseExamId(roomOrExamId) {
  const s = String(roomOrExamId || '').trim();
  const idx = s.indexOf('::class::');
  return idx !== -1 ? s.slice(0, idx) : s;
}

function resolveProctorRoomId(examId, classId) {
  const eId = String(examId || '').trim();
  if (!eId) return '';
  if (eId.includes('::class::')) return eId;
  const cId = String(classId || '').trim();
  if (!cId || cId === 'all' || cId === 'ALL' || cId === 'ALL_CLASSES') return eId;
  return `${eId}::class::${cId}`;
}

function computeLateInfo(joinedAtMs, openTimeStr, thresholdMin) {
  if (!openTimeStr || !joinedAtMs) return { isLate: false, lateMinutes: 0 };
  const openMs = new Date(openTimeStr).getTime();
  if (isNaN(openMs)) return { isLate: false, lateMinutes: 0 };
  const grace = Math.max(0, Number(thresholdMin) || 0) * 60000;
  if (joinedAtMs > openMs + grace) {
    return {
      isLate: true,
      lateMinutes: Math.max(1, Math.round((joinedAtMs - openMs) / 60000))
    };
  }
  return { isLate: false, lateMinutes: 0 };
}

function serializeProctorStudent(st, now = Date.now(), opts = {}) {
  const roomSize = Number(opts.roomSize) || 0;
  const examId = opts.examId || '';
  const includeSnapshots = opts.includeSnapshots !== false;
  const intervals = getRecommendedProctorIntervals(roomSize, opts);
  const offlineThreshold = Math.max(18000, Math.round(intervals.heartbeatMs * 2.5));
  const dualCamThreshold = Math.max(20000, Math.round(intervals.dualCamMs * 3));

  let effectiveStatus = st.status || 'online';
  if (effectiveStatus === 'online' && st.lastHeartbeat && (now - st.lastHeartbeat > offlineThreshold)) {
    effectiveStatus = 'disconnected';
  }
  const dualCamConnected = !!(st.dualCamLastSeen && (now - st.dualCamLastSeen <= dualCamThreshold));
  const hasSnapshot = !!st.lastSnapshot;
  const hasDualCamSnapshot = !!st.dualCamSnapshot;
  const snapshotUrl = (hasSnapshot && examId)
    ? `/api/proctor/snapshot?examId=${encodeURIComponent(examId)}&studentId=${encodeURIComponent(st.studentId)}&type=main&v=${st.snapshotSeq || 1}`
    : null;
  const dualCamSnapshotUrl = (hasDualCamSnapshot && examId)
    ? `/api/proctor/snapshot?examId=${encodeURIComponent(examId)}&studentId=${encodeURIComponent(st.studentId)}&type=dual&v=${st.dualCamSeq || 1}`
    : null;

  return {
    studentId: st.studentId,
    studentName: st.studentName,
    classId: st.classId || '',
    status: effectiveStatus,
    joinedAt: st.joinedAt,
    lastHeartbeat: st.lastHeartbeat,
    isLate: !!st.isLate,
    lateMinutes: st.lateMinutes || 0,
    answeredCount: st.answeredCount || 0,
    totalCount: st.totalCount || 0,
    violationCount: st.violationCount || 0,
    violations: (st.violations || []).slice(-10).map(v => includeSnapshots ? v : { ...v, snapshot: null }),
    hasSnapshot,
    snapshotSeq: st.snapshotSeq || 0,
    snapshotUrl,
    lastSnapshot: includeSnapshots ? (st.lastSnapshot || null) : null,
    camActive: !!st.camActive,
    micActive: !!st.micActive,
    dualCamConnected,
    dualCamLastSeen: st.dualCamLastSeen || null,
    hasDualCamSnapshot,
    dualCamSeq: st.dualCamSeq || 0,
    dualCamSnapshotUrl,
    dualCamSnapshot: includeSnapshots ? (st.dualCamSnapshot || null) : null,
    submittedAt: st.submittedAt || null,
    score: st.score !== undefined ? st.score : null,
    reminders: (st.reminders || []).slice(-10)
  };
}

module.exports = {
  serverHasCoreData,
  sanitizeAndDeduplicate,
  applyServerGradebookUpdate,
  getCoreCounts,
  validateSaveGuard,
  clearCoreStateFields,
  sanitizeFilename,
  getRecommendedProctorIntervals,
  decodeBase64DataUrl,
  parseBaseExamId,
  resolveProctorRoomId,
  computeLateInfo,
  serializeProctorStudent
};
