/**
 * Shared Netlify backend store built on @netlify/database (Postgres)
 * and @netlify/blobs, providing multi-instance concurrency safety for
 * THCS LMS database sync, exams, assignments, proctoring, Plickers, and uploads.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDatabase } from '@netlify/database';
import { getDeployStore, getStore } from '@netlify/blobs';
import lmsCore from '../../lib/lms_core.js';

const {
  serverHasCoreData,
  sanitizeAndDeduplicate,
  applyServerGradebookUpdate,
  validateSaveGuard,
  clearCoreStateFields,
  parseBaseExamId,
  resolveProctorRoomId,
  computeLateInfo,
  getRecommendedProctorIntervals,
  serializeProctorStudent
} = lmsCore;

export function getRuntimeEnv(name) {
  try {
    if (typeof Netlify !== 'undefined' && Netlify?.env && typeof Netlify.env.get === 'function') {
      const val = Netlify.env.get(name);
      if (val !== undefined && val !== null && val !== '') return String(val);
    }
  } catch {}
  if (typeof process !== 'undefined' && process.env && process.env[name]) {
    return String(process.env[name]);
  }
  return '';
}

// Single module-scoped database instance per Netlify Function container
let _dbSingleton = null;
let _testBlobStoreOverride = null;

function initDbSingletonIfConfigured() {
  if (!_dbSingleton && getRuntimeEnv('NETLIFY_DB_URL')) {
    _dbSingleton = getDatabase();
  }
  return _dbSingleton;
}
initDbSingletonIfConfigured();

export function _setTestStore({ db = null, blobStore = null } = {}) {
  _dbSingleton = db;
  _testBlobStoreOverride = blobStore;
}

export function getDb() {
  return initDbSingletonIfConfigured() || _dbSingleton;
}

export function requireDb() {
  const db = getDb();
  if (!db) {
    throw new Error('Netlify Database chưa được cấu hình (thiếu NETLIFY_DB_URL).');
  }
  return db;
}

export function getUploadsBlobStore(context) {
  if (_testBlobStoreOverride) return _testBlobStoreOverride;
  const deployCtx = context?.deploy?.context;
  if (!deployCtx || deployCtx === 'production') {
    return getStore({ name: 'lms-uploads', consistency: 'strong' });
  }
  return getDeployStore('lms-uploads');
}

const FALLBACK_SEED_STATE = {
  users: [
    { id: 'usr_admin', name: 'Quản trị viên hệ thống', username: 'admin', groupId: 'admin', status: 'active' }
  ],
  teachers: [],
  students: [],
  classes: [],
  classesList: [],
  parents: [],
  exams: [],
  assignments: [],
  questions: [],
  uploadedFiles: [],
  submissions: [],
  examAttempts: [],
  examViolationLogs: [],
  attendance: [],
  gradebook: [],
  recycleBin: [],
  teachingTools: []
};

let _cachedSeedState = null;
function loadInitialSeedState() {
  if (_cachedSeedState) return JSON.parse(JSON.stringify(_cachedSeedState));
  const candidatePaths = [
    path.resolve(process.cwd(), 'data', 'database.json')
  ];
  try {
    candidatePaths.unshift(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'data', 'database.json'));
  } catch {}

  for (const p of candidatePaths) {
    try {
      if (fs.existsSync(p)) {
        const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
        _cachedSeedState = parsed;
        return JSON.parse(JSON.stringify(parsed));
      }
    } catch {}
  }
  return JSON.parse(JSON.stringify(FALLBACK_SEED_STATE));
}

export async function ensureMainStateRow(queryRunner) {
  const db = requireDb();
  const runner = queryRunner || db.pool;
  const existing = await runner.query('SELECT id FROM lms_state WHERE id = $1', ['main']);
  if (existing.rows.length > 0) return;
  const seed = sanitizeAndDeduplicate(loadInitialSeedState());
  const now = Date.now();
  await runner.query(
    `INSERT INTO lms_state (id, data, version, last_modified, cleared_at, updated_at)
     VALUES ($1, $2::jsonb, 1, $3, 0, NOW())
     ON CONFLICT (id) DO NOTHING`,
    ['main', JSON.stringify(seed), now]
  );
}

export async function getDbVersionMeta() {
  const db = requireDb();
  await ensureMainStateRow(db.pool);
  const res = await db.pool.query(
    `SELECT version, last_modified, cleared_at,
            jsonb_array_length(COALESCE(data->'teachers', '[]'::jsonb)) AS teachers_cnt,
            jsonb_array_length(COALESCE(data->'students', '[]'::jsonb)) AS students_cnt,
            jsonb_array_length(COALESCE(data->'classesList', '[]'::jsonb)) AS classes_list_cnt,
            jsonb_array_length(COALESCE(data->'classes', '[]'::jsonb)) AS classes_cnt
     FROM lms_state WHERE id = $1`,
    ['main']
  );
  const row = res.rows[0] || { version: 1, last_modified: 0, cleared_at: 0 };
  const classesCount = Number(row.classes_list_cnt) > 0 ? Number(row.classes_list_cnt) : Number(row.classes_cnt || 0);
  return {
    version: Number(row.version) || 1,
    lastModified: Number(row.last_modified) || 0,
    clearedAt: Number(row.cleared_at) || 0,
    etag: `"v${Number(row.version) || 1}-${Number(row.last_modified) || 0}"`,
    counts: {
      teachers: Number(row.teachers_cnt) || 0,
      classes: classesCount,
      students: Number(row.students_cnt) || 0
    }
  };
}

function mergeHydratedRows(stateData, attemptRows, gradebookRows, submissionRows) {
  const data = (stateData && typeof stateData === 'object') ? { ...stateData } : {};

  // Merge examAttempts keeping latest concurrent rows at the front
  const attemptSeen = new Set();
  const mergedAttempts = [];
  for (const r of attemptRows) {
    const item = r?.data;
    if (!item || typeof item !== 'object') continue;
    const key = item.id ? String(item.id) : String(r.id);
    if (!attemptSeen.has(key)) {
      attemptSeen.add(key);
      mergedAttempts.push(item);
    }
  }
  if (Array.isArray(data.examAttempts)) {
    for (const item of data.examAttempts) {
      if (!item || typeof item !== 'object') continue;
      const key = item.id ? String(item.id) : '';
      if (!key || !attemptSeen.has(key)) {
        if (key) attemptSeen.add(key);
        mergedAttempts.push(item);
      }
    }
  }
  data.examAttempts = mergedAttempts;

  // Merge gradebook keyed by studentId::subjectId
  const gbMap = new Map();
  if (Array.isArray(data.gradebook)) {
    for (const rec of data.gradebook) {
      if (!rec) continue;
      const k = `${String(rec.studentId || '').trim()}::${String(rec.subjectId || 'toan').trim()}`;
      gbMap.set(k, rec);
    }
  }
  for (const r of gradebookRows) {
    const rec = r?.data;
    if (!rec) continue;
    const k = `${String(rec.studentId || r.student_id || '').trim()}::${String(rec.subjectId || r.subject_id || 'toan').trim()}`;
    gbMap.set(k, rec);
  }
  data.gradebook = Array.from(gbMap.values());

  // Merge submissions keyed by id or assignmentId::studentId
  const subList = [];
  const subIndexMap = new Map();
  const upsertSubLocal = (sub) => {
    if (!sub || typeof sub !== 'object') return;
    const idKey = sub.id ? `id:${String(sub.id)}` : '';
    const pairKey = (sub.assignmentId && sub.studentId) ? `pair:${sub.assignmentId}::${sub.studentId}` : '';
    let existingIdx = -1;
    if (idKey && subIndexMap.has(idKey)) existingIdx = subIndexMap.get(idKey);
    else if (pairKey && subIndexMap.has(pairKey)) existingIdx = subIndexMap.get(pairKey);

    if (existingIdx !== -1) {
      subList[existingIdx] = { ...subList[existingIdx], ...sub };
    } else {
      const idx = subList.length;
      subList.push(sub);
      if (idKey) subIndexMap.set(idKey, idx);
      if (pairKey) subIndexMap.set(pairKey, idx);
    }
  };
  if (Array.isArray(data.submissions)) data.submissions.forEach(upsertSubLocal);
  for (const r of submissionRows) {
    if (r?.data) upsertSubLocal(r.data);
  }
  data.submissions = subList;

  return data;
}

export async function getHydratedDbState() {
  const db = requireDb();
  await ensureMainStateRow(db.pool);

  const [mainRes, attemptRes, gbRes, subRes] = await Promise.all([
    db.pool.query('SELECT data, version, last_modified, cleared_at FROM lms_state WHERE id = $1', ['main']),
    db.pool.query('SELECT id, data, created_at FROM lms_exam_attempts ORDER BY created_at DESC'),
    db.pool.query('SELECT id, student_id, subject_id, data, updated_at FROM lms_gradebook ORDER BY updated_at ASC'),
    db.pool.query('SELECT id, assignment_id, student_id, data, updated_at FROM lms_submissions ORDER BY updated_at ASC')
  ]);

  const mainRow = mainRes.rows[0];
  const version = Number(mainRow?.version) || 1;
  const lastModified = Number(mainRow?.last_modified) || 0;
  const clearedAt = Number(mainRow?.cleared_at) || 0;

  const state = mergeHydratedRows(mainRow?.data || {}, attemptRes.rows, gbRes.rows, subRes.rows);
  state._version = version;
  state._lastModified = lastModified;
  if (clearedAt > 0) state._clearedAt = clearedAt;

  return {
    state,
    version,
    lastModified,
    clearedAt,
    etag: `"v${version}-${lastModified}"`
  };
}

async function syncRelationalCollections(client, sanitized, { replaceAll, now }) {
  const attempts = Array.isArray(sanitized.examAttempts) ? sanitized.examAttempts : [];
  const gradebook = Array.isArray(sanitized.gradebook) ? sanitized.gradebook : [];
  const submissions = Array.isArray(sanitized.submissions) ? sanitized.submissions : [];

  if (replaceAll) {
    await client.query('DELETE FROM lms_exam_attempts');
    await client.query('DELETE FROM lms_gradebook');
    await client.query('DELETE FROM lms_submissions');
  }

  // Deduplicate by primary/conflict key before batch upsert so Postgres ON CONFLICT never hits duplicate row in same statement
  const attemptMap = new Map();
  for (let i = 0; i < attempts.length; i++) {
    const a = attempts[i];
    if (!a || typeof a !== 'object') continue;
    const aid = String(a.id || `att_${now}_${i}`);
    const createdAt = Number(a.createdAt) || new Date(a.submittedAt || now).getTime() || (now - i);
    attemptMap.set(aid, { id: aid, examId: String(a.examId || ''), studentId: String(a.studentId || ''), json: JSON.stringify(a), createdAt });
  }
  if (attemptMap.size > 0) {
    const vals = Array.from(attemptMap.values());
    await client.query(
      `INSERT INTO lms_exam_attempts (id, exam_id, student_id, data, created_at)
       SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::jsonb[], $5::bigint[])
       ON CONFLICT (id) DO UPDATE SET exam_id = EXCLUDED.exam_id, student_id = EXCLUDED.student_id, data = EXCLUDED.data`,
      [vals.map(v => v.id), vals.map(v => v.examId), vals.map(v => v.studentId), vals.map(v => v.json), vals.map(v => v.createdAt)]
    );
  }

  const gbMap = new Map();
  for (const g of gradebook) {
    if (!g || !g.studentId) continue;
    const sid = String(g.studentId).trim();
    const subId = String(g.subjectId || 'toan').trim();
    const gid = String(g.id || `gb_${sid}_${subId}`);
    const updatedAt = new Date(g.updatedAt || now).getTime() || now;
    gbMap.set(`${sid}::${subId}`, { id: gid, studentId: sid, subjectId: subId, json: JSON.stringify(g), updatedAt });
  }
  if (gbMap.size > 0) {
    const vals = Array.from(gbMap.values());
    await client.query(
      `INSERT INTO lms_gradebook (id, student_id, subject_id, data, updated_at)
       SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::jsonb[], $5::bigint[])
       ON CONFLICT (student_id, subject_id) DO UPDATE SET id = EXCLUDED.id, data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
      [vals.map(v => v.id), vals.map(v => v.studentId), vals.map(v => v.subjectId), vals.map(v => v.json), vals.map(v => v.updatedAt)]
    );
  }

  const subMap = new Map();
  for (let i = 0; i < submissions.length; i++) {
    const s = submissions[i];
    if (!s || typeof s !== 'object') continue;
    const sid = String(s.id || `sub_${s.assignmentId || 'asm'}_${s.studentId || i}`);
    const updatedAt = new Date(s.submittedAt || s.updatedAt || now).getTime() || now;
    subMap.set(sid, { id: sid, assignmentId: String(s.assignmentId || ''), studentId: String(s.studentId || ''), json: JSON.stringify(s), updatedAt });
  }
  if (subMap.size > 0) {
    const vals = Array.from(subMap.values());
    await client.query(
      `INSERT INTO lms_submissions (id, assignment_id, student_id, data, updated_at)
       SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::jsonb[], $5::bigint[])
       ON CONFLICT (id) DO UPDATE SET assignment_id = EXCLUDED.assignment_id, student_id = EXCLUDED.student_id, data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
      [vals.map(v => v.id), vals.map(v => v.assignmentId), vals.map(v => v.studentId), vals.map(v => v.json), vals.map(v => v.updatedAt)]
    );
  }
}

export async function saveDbState(incomingState) {
  const db = requireDb();
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await ensureMainStateRow(client);

    const [mainRes, attemptRes, gbRes, subRes] = await Promise.all([
      client.query('SELECT data, version, last_modified, cleared_at FROM lms_state WHERE id = $1 FOR UPDATE', ['main']),
      client.query('SELECT id, data FROM lms_exam_attempts'),
      client.query('SELECT id, student_id, subject_id, data FROM lms_gradebook'),
      client.query('SELECT id, assignment_id, student_id, data FROM lms_submissions')
    ]);

    const mainRow = mainRes.rows[0];
    const curVersion = Number(mainRow.version) || 1;
    const curLastModified = Number(mainRow.last_modified) || 0;
    const currentState = mergeHydratedRows(mainRow.data || {}, attemptRes.rows, gbRes.rows, subRes.rows);

    const saveCheck = validateSaveGuard(currentState, curVersion, curLastModified, incomingState);
    if (saveCheck.blocked) {
      await client.query('ROLLBACK');
      return {
        ok: false,
        conflict: true,
        reason: 'STALE_OR_EMPTY_OVERWRITE_BLOCKED',
        version: curVersion,
        timestamp: curLastModified,
        curCounts: saveCheck.curCounts,
        incCounts: saveCheck.incCounts
      };
    }

    const incVer = Number(incomingState?._version) || 0;
    const hasExplicitReplace = !!(incomingState && (
      incomingState._restoredAt ||
      incomingState._importedAt ||
      incomingState._forceOverwrite ||
      (incomingState._clearedAt && incomingState._clearedAt >= curLastModified)
    ));

    const cleanIncoming = (incomingState && typeof incomingState === 'object') ? { ...incomingState } : {};
    delete cleanIncoming._forceOverwrite;
    delete cleanIncoming._allowEmptyServerSave;

    const sanitized = sanitizeAndDeduplicate(cleanIncoming);
    if (serverHasCoreData(sanitized) && sanitized._clearedAt && (!sanitized._lastModified || sanitized._lastModified >= sanitized._clearedAt)) {
      delete sanitized._clearedAt;
    }

    const now = Date.now();
    const nextVersion = curVersion + 1;
    sanitized._version = nextVersion;
    sanitized._lastModified = now;

    await syncRelationalCollections(client, sanitized, {
      replaceAll: hasExplicitReplace || (incVer >= curVersion),
      now
    });

    await client.query(
      `UPDATE lms_state
       SET data = $1::jsonb, version = $2, last_modified = $3, cleared_at = $4, updated_at = NOW()
       WHERE id = $5`,
      [JSON.stringify(sanitized), nextVersion, now, Number(sanitized._clearedAt) || 0, 'main']
    );

    await client.query('COMMIT');
    return { ok: true, version: nextVersion, timestamp: now };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch {}
    throw err;
  } finally {
    client.release();
  }
}

export async function clearDbState() {
  const db = requireDb();
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await ensureMainStateRow(client);
    const res = await client.query('SELECT data, version FROM lms_state WHERE id = $1 FOR UPDATE', ['main']);
    const row = res.rows[0];
    const nextVersion = (Number(row?.version) || 1) + 1;
    const cleared = clearCoreStateFields({ ...(row?.data || {}) });
    const now = Date.now();
    cleared._version = nextVersion;
    cleared._lastModified = now;
    cleared._clearedAt = now;

    await client.query('DELETE FROM lms_exam_attempts');
    await client.query('DELETE FROM lms_submissions');
    await client.query(
      `UPDATE lms_state
       SET data = $1::jsonb, version = $2, last_modified = $3, cleared_at = $4, updated_at = NOW()
       WHERE id = $5`,
      [JSON.stringify(cleared), nextVersion, now, now, 'main']
    );

    await client.query('COMMIT');
    return { ok: true, version: nextVersion, timestamp: now };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch {}
    throw err;
  } finally {
    client.release();
  }
}

export async function submitExamAttempt(payload) {
  const db = requireDb();
  const attempt = (payload && payload.attempt && typeof payload.attempt === 'object') ? payload.attempt : payload;
  const now = Date.now();
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await ensureMainStateRow(client);

    let attemptId = attempt && attempt.id ? String(attempt.id) : '';
    if (attempt && typeof attempt === 'object') {
      if (!attemptId) attemptId = `att_${now}_${Math.floor(Math.random() * 10000)}`;
      const exist = await client.query('SELECT data FROM lms_exam_attempts WHERE id = $1 FOR UPDATE', [attemptId]);
      const merged = exist.rows[0]?.data ? { ...exist.rows[0].data, ...attempt, id: attemptId } : { ...attempt, id: attemptId };
      await client.query(
        `INSERT INTO lms_exam_attempts (id, exam_id, student_id, data, created_at)
         VALUES ($1, $2, $3, $4::jsonb, $5)
         ON CONFLICT (id) DO UPDATE SET exam_id = EXCLUDED.exam_id, student_id = EXCLUDED.student_id, data = EXCLUDED.data`,
        [attemptId, String(merged.examId || ''), String(merged.studentId || ''), JSON.stringify(merged), now]
      );
    }

    if (payload && payload.gradebookUpdate && payload.gradebookUpdate.studentId) {
      const upd = payload.gradebookUpdate;
      const sid = String(upd.studentId).trim();
      const subId = String(upd.subjectId || 'toan').trim();
      const gbRes = await client.query(
        'SELECT id, data FROM lms_gradebook WHERE student_id = $1 AND subject_id = $2 FOR UPDATE',
        [sid, subId]
      );
      let baseRec = gbRes.rows[0]?.data || null;
      if (!baseRec) {
        const stuRes = await client.query(
          `SELECT elem FROM lms_state, jsonb_array_elements(COALESCE(data->'students', '[]'::jsonb)) elem
           WHERE lms_state.id = 'main' AND elem->>'id' = $1 LIMIT 1`,
          [sid]
        );
        const tempDb = {
          students: stuRes.rows[0]?.elem ? [stuRes.rows[0].elem] : [],
          gradebook: []
        };
        const updatedRec = applyServerGradebookUpdate(tempDb, upd);
        baseRec = updatedRec;
      } else {
        const tempDb = { students: [], gradebook: [baseRec] };
        baseRec = applyServerGradebookUpdate(tempDb, upd);
      }
      if (baseRec) {
        const gid = String(gbRes.rows[0]?.id || baseRec.id || `gb_${sid}_${subId}`);
        await client.query(
          `INSERT INTO lms_gradebook (id, student_id, subject_id, data, updated_at)
           VALUES ($1, $2, $3, $4::jsonb, $5)
           ON CONFLICT (student_id, subject_id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
          [gid, sid, subId, JSON.stringify(baseRec), now]
        );
      }
    }

    const verRes = await client.query(
      `UPDATE lms_state SET version = version + 1, last_modified = $1, updated_at = NOW()
       WHERE id = 'main' RETURNING version, last_modified`,
      [now]
    );
    await client.query('COMMIT');
    return {
      success: true,
      attemptId,
      version: Number(verRes.rows[0]?.version) || 1,
      timestamp: Number(verRes.rows[0]?.last_modified) || now
    };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch {}
    throw err;
  } finally {
    client.release();
  }
}

export async function submitAssignmentSubmission(payload) {
  const db = requireDb();
  const sub = (payload && payload.submission && typeof payload.submission === 'object') ? payload.submission : payload;
  const now = Date.now();
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await ensureMainStateRow(client);

    let subId = sub && sub.id ? String(sub.id) : '';
    if (sub && typeof sub === 'object') {
      let existingRow = null;
      if (subId) {
        const r = await client.query('SELECT id, data FROM lms_submissions WHERE id = $1 FOR UPDATE', [subId]);
        existingRow = r.rows[0] || null;
      }
      if (!existingRow && sub.assignmentId && sub.studentId) {
        const r = await client.query(
          'SELECT id, data FROM lms_submissions WHERE assignment_id = $1 AND student_id = $2 FOR UPDATE LIMIT 1',
          [String(sub.assignmentId), String(sub.studentId)]
        );
        existingRow = r.rows[0] || null;
      }
      const finalId = String(existingRow?.id || subId || `sub_${now}_${Math.floor(Math.random() * 10000)}`);
      const merged = existingRow?.data ? { ...existingRow.data, ...sub, id: finalId } : { ...sub, id: finalId };
      subId = finalId;
      await client.query(
        `INSERT INTO lms_submissions (id, assignment_id, student_id, data, updated_at)
         VALUES ($1, $2, $3, $4::jsonb, $5)
         ON CONFLICT (id) DO UPDATE SET assignment_id = EXCLUDED.assignment_id, student_id = EXCLUDED.student_id, data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
        [finalId, String(merged.assignmentId || ''), String(merged.studentId || ''), JSON.stringify(merged), now]
      );
    }

    const verRes = await client.query(
      `UPDATE lms_state SET version = version + 1, last_modified = $1, updated_at = NOW()
       WHERE id = 'main' RETURNING version, last_modified`,
      [now]
    );
    await client.query('COMMIT');
    return {
      success: true,
      submissionId: subId,
      version: Number(verRes.rows[0]?.version) || 1,
      timestamp: Number(verRes.rows[0]?.last_modified) || now
    };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch {}
    throw err;
  } finally {
    client.release();
  }
}

// =========================================================================
// Live Exam Proctoring Rooms & Students (Postgres)
// =========================================================================

export async function getOrCreateProctorRoom(examId, classId = '') {
  const id = resolveProctorRoomId(examId, classId);
  if (!id) return null;
  const db = requireDb();
  const baseExamId = parseBaseExamId(id);
  const derivedClass = id.includes('::class::') ? id.slice(id.indexOf('::class::') + 9) : (String(classId || '').trim() || '');
  const existing = await db.pool.query('SELECT * FROM proctor_rooms WHERE exam_id = $1', [id]);
  if (existing.rows.length > 0) return existing.rows[0];

  // Inherit openTime / lateThreshold from any sibling room of same baseExamId if present
  const baseCfgRes = await db.pool.query(
    'SELECT late_threshold_minutes, open_time FROM proctor_rooms WHERE base_exam_id = $1 ORDER BY created_at ASC LIMIT 1',
    [baseExamId]
  );
  const lateMins = baseCfgRes.rows[0]?.late_threshold_minutes ?? 5;
  const openTime = baseCfgRes.rows[0]?.open_time ?? null;
  const now = Date.now();
  await db.pool.query(
    `INSERT INTO proctor_rooms (exam_id, base_exam_id, class_id, late_threshold_minutes, open_time, created_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (exam_id) DO NOTHING`,
    [id, baseExamId, derivedClass, lateMins, openTime, now]
  );
  const finalRes = await db.pool.query('SELECT * FROM proctor_rooms WHERE exam_id = $1', [id]);
  return finalRes.rows[0];
}

export async function getExamProctorRooms(examId) {
  const baseId = parseBaseExamId(examId);
  if (!baseId) return [];
  const db = requireDb();
  const res = await db.pool.query('SELECT * FROM proctor_rooms WHERE base_exam_id = $1 ORDER BY created_at ASC', [baseId]);
  return res.rows;
}

export async function getRoomStudents(roomId) {
  const db = requireDb();
  const res = await db.pool.query('SELECT student_id, data FROM proctor_students WHERE room_id = $1', [roomId]);
  return res.rows.map(r => r.data);
}

export async function getRoomStudentCount(roomId) {
  const db = requireDb();
  const res = await db.pool.query('SELECT COUNT(*)::int AS cnt FROM proctor_students WHERE room_id = $1', [roomId]);
  return Number(res.rows[0]?.cnt) || 0;
}

export async function findProctorRoomAndStudent(examId, studentId, classId = '') {
  const baseId = parseBaseExamId(examId);
  const sid = String(studentId || '').trim();
  if (!baseId || !sid) return { room: null, st: null };
  const db = requireDb();

  const directKey = resolveProctorRoomId(examId, classId);
  const directRes = await db.pool.query(
    `SELECT r.*, ps.data AS student_data
     FROM proctor_rooms r
     LEFT JOIN proctor_students ps ON ps.room_id = r.exam_id AND ps.student_id = $2
     WHERE r.exam_id = $1`,
    [directKey, sid]
  );
  if (directRes.rows[0]?.student_data) {
    const { student_data, ...room } = directRes.rows[0];
    return { room, st: student_data };
  }

  const anyRes = await db.pool.query(
    `SELECT r.*, ps.data AS student_data
     FROM proctor_students ps
     JOIN proctor_rooms r ON r.exam_id = ps.room_id
     WHERE r.base_exam_id = $1 AND ps.student_id = $2
     LIMIT 1`,
    [baseId, sid]
  );
  if (anyRes.rows[0]) {
    const { student_data, ...room } = anyRes.rows[0];
    return { room, st: student_data };
  }

  if (directRes.rows[0]) {
    const { student_data, ...room } = directRes.rows[0];
    return { room, st: null };
  }
  const fallbackBase = await db.pool.query('SELECT * FROM proctor_rooms WHERE exam_id = $1', [baseId]);
  return { room: fallbackBase.rows[0] || null, st: null };
}

export async function upsertProctorStudent(roomId, studentObj) {
  const db = requireDb();
  await db.pool.query(
    `INSERT INTO proctor_students (room_id, student_id, data, last_heartbeat)
     VALUES ($1, $2, $3::jsonb, $4)
     ON CONFLICT (room_id, student_id) DO UPDATE SET data = EXCLUDED.data, last_heartbeat = EXCLUDED.last_heartbeat`,
    [roomId, String(studentObj.studentId), JSON.stringify(studentObj), Number(studentObj.lastHeartbeat) || Date.now()]
  );
}

export function buildSerializedProctorRoom(roomRow, studentsArr, opts = {}) {
  const now = Date.now();
  const roomSize = studentsArr.length;
  const includeSnapshots = opts.includeSnapshots !== undefined ? opts.includeSnapshots : (roomSize <= 150);
  const intervals = getRecommendedProctorIntervals(roomSize, { disableStudentSSE: true });
  return {
    examId: roomRow.exam_id,
    lateThresholdMinutes: Number(roomRow.late_threshold_minutes) || 0,
    openTime: roomRow.open_time || null,
    students: studentsArr.map(st => serializeProctorStudent(st, now, { roomSize, examId: roomRow.exam_id, includeSnapshots, disableStudentSSE: true })),
    totalStudents: roomSize,
    recommendedIntervals: intervals,
    lightMode: !includeSnapshots,
    serverTime: now
  };
}

export async function pushProctorAlertToTargets(roomId, targetStudentId, alertObj) {
  const db = requireDb();
  const res = targetStudentId === 'ALL'
    ? await db.pool.query('SELECT student_id, data FROM proctor_students WHERE room_id = $1', [roomId])
    : await db.pool.query('SELECT student_id, data FROM proctor_students WHERE room_id = $1 AND student_id = $2', [roomId, String(targetStudentId)]);

  let delivered = 0;
  for (const row of res.rows) {
    const st = { ...row.data };
    if (!Array.isArray(st.reminders)) st.reminders = [];
    st.reminders.push({
      id: alertObj.id,
      mode: alertObj.mode,
      message: alertObj.message,
      teacherName: alertObj.teacherName,
      timestamp: alertObj.timestamp,
      ackedAt: null
    });
    if (st.reminders.length > 20) st.reminders.shift();

    if (!Array.isArray(st.pendingAlerts)) st.pendingAlerts = [];
    st.pendingAlerts.push(alertObj);
    if (st.pendingAlerts.length > 5) st.pendingAlerts.shift();

    await upsertProctorStudent(roomId, st);
    delivered++;
  }
  return delivered;
}

export async function saveProctorAudio(id, dataUrl) {
  const db = requireDb();
  const now = Date.now();
  await db.pool.query(
    `INSERT INTO proctor_audio (id, data_url, created_at) VALUES ($1, $2, $3)
     ON CONFLICT (id) DO UPDATE SET data_url = EXCLUDED.data_url, created_at = EXCLUDED.created_at`,
    [id, dataUrl, now]
  );
  // Keep recent 40 audio alerts only
  await db.pool.query('DELETE FROM proctor_audio WHERE created_at < $1', [now - 2 * 3600 * 1000]);
}

export async function getProctorAudio(id) {
  const db = requireDb();
  const res = await db.pool.query('SELECT data_url FROM proctor_audio WHERE id = $1', [id]);
  return res.rows[0]?.data_url || null;
}

// =========================================================================
// Realtime Ephemeral Channels (Cam Stream, Plickers, Remote Cmd)
// =========================================================================

export async function getRealtimeChannel(channelKey, defaultValue = {}) {
  const db = requireDb();
  const res = await db.pool.query('SELECT data, updated_at FROM realtime_channels WHERE channel_key = $1', [channelKey]);
  if (res.rows.length === 0) return { data: defaultValue, updatedAt: 0 };
  return { data: res.rows[0].data || defaultValue, updatedAt: Number(res.rows[0].updated_at) || 0 };
}

export async function updateRealtimeChannel(channelKey, updater) {
  const db = requireDb();
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const res = await client.query('SELECT data FROM realtime_channels WHERE channel_key = $1 FOR UPDATE', [channelKey]);
    const current = res.rows[0]?.data || null;
    const next = await updater(current);
    const now = Date.now();
    await client.query(
      `INSERT INTO realtime_channels (channel_key, data, updated_at)
       VALUES ($1, $2::jsonb, $3)
       ON CONFLICT (channel_key) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
      [channelKey, JSON.stringify(next), now]
    );
    await client.query('COMMIT');
    return { data: next, updatedAt: now };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch {}
    throw err;
  } finally {
    client.release();
  }
}

export { computeLateInfo, parseBaseExamId, resolveProctorRoomId, getRecommendedProctorIntervals };
