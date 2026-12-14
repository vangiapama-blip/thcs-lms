const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const os = require('os');
const aiAnswerDetector = require('./ai_answer_detector.js');
const {
  serverHasCoreData,
  sanitizeAndDeduplicate,
  applyServerGradebookUpdate,
  validateSaveGuard,
  clearCoreStateFields,
  sanitizeFilename,
  getRecommendedProctorIntervals,
  decodeBase64DataUrl,
  parseBaseExamId,
  resolveProctorRoomId,
  computeLateInfo,
  serializeProctorStudent
} = require('./lib/lms_core.js');
const {
  MIME_TYPES,
  COMPRESSIBLE_TYPES,
  extractTextFromDocxBuffer,
  decodeSmartTextBuffer
} = require('./lib/docx_extractor.js');

function getLocalIP() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return '127.0.0.1';
}

const PORT = process.env.PORT || 8080;
const PUBLIC_DIR = __dirname;
const UPLOADS_DIR = process.env.UPLOADS_DIR ? path.resolve(process.env.UPLOADS_DIR) : path.join(PUBLIC_DIR, 'uploads');
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(PUBLIC_DIR, 'data');
const DB_FILE = path.join(DATA_DIR, 'database.json');

// Ensure storage directories exist
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// =========================================================================
// 🚀 IN-MEMORY CENTRAL DATABASE ENGINE WITH ATOMIC PERSISTENCE QUEUE
// =========================================================================
let inMemoryDB = null;
let isSaving = false;
let saveScheduled = false;
let dbVersion = 1;
let lastModified = 0;

let dbStateCache = { version: -1, etag: '', jsonBuf: null, gzipBuf: null, building: null, buildingVer: -1 };
function invalidateDbStateCache() {
  dbStateCache.version = -1;
  dbStateCache.etag = '';
  dbStateCache.jsonBuf = null;
  dbStateCache.gzipBuf = null;
  dbStateCache.building = null;
  dbStateCache.buildingVer = -1;
}

async function getSerializedDbState() {
  const curVer = dbVersion;
  const curMod = lastModified;
  const curEtag = `W/"db-v${curVer}-${curMod}"`;
  if (dbStateCache.version === curVer && dbStateCache.etag === curEtag && dbStateCache.jsonBuf) {
    return dbStateCache;
  }
  if (dbStateCache.building && dbStateCache.buildingVer === curVer) {
    return dbStateCache.building;
  }
  const buildP = (async () => {
    if (inMemoryDB) {
      inMemoryDB._version = curVer;
      inMemoryDB._lastModified = curMod;
    }
    const jsonBuf = Buffer.from(JSON.stringify(inMemoryDB || {}), 'utf8');
    const gzipBuf = await new Promise((resolve) => {
      zlib.gzip(jsonBuf, { level: 6 }, (err, gz) => resolve(err ? null : gz));
    });
    const entry = { version: curVer, etag: curEtag, jsonBuf, gzipBuf, building: null, buildingVer: -1 };
    if (dbVersion === curVer && lastModified === curMod) {
      dbStateCache = entry;
    }
    return entry;
  })();
  dbStateCache.buildingVer = curVer;
  dbStateCache.building = buildP;
  try {
    return await buildP;
  } finally {
    if (dbStateCache.building === buildP) dbStateCache.building = null;
  }
}

function loadDBFromDisk() {
  try {
    const seedFile = path.join(PUBLIC_DIR, 'data', 'database.json');
    if (!fs.existsSync(DB_FILE) && DB_FILE !== seedFile && fs.existsSync(seedFile)) {
      fs.copyFileSync(seedFile, DB_FILE);
    }
    if (fs.existsSync(DB_FILE)) {
      const raw = fs.readFileSync(DB_FILE, 'utf8');
      inMemoryDB = JSON.parse(raw);
      inMemoryDB = sanitizeAndDeduplicate(inMemoryDB);
      dbVersion = (inMemoryDB && Number.isFinite(inMemoryDB._version)) ? inMemoryDB._version : 1;
      lastModified = (inMemoryDB && Number.isFinite(inMemoryDB._lastModified)) ? inMemoryDB._lastModified : 0;
      inMemoryDB._version = dbVersion;
      inMemoryDB._lastModified = lastModified;
      console.log('✅ Central Database loaded into memory and deduplicated. Version:', dbVersion);
    } else {
      inMemoryDB = {
        schoolInfo: { name: 'TH-THCS AMA TRANG LƠNG', address: 'Dliê Ya, Đắk Lắk' },
        teachers: [],
        students: [],
        classes: [],
        subjects: [],
        questions: [],
        exams: [],
        assignments: [],
        submissions: [],
        examAttempts: [],
        uploadedFiles: [],
        attendance: [],
        teachingTools: []
      };
      inMemoryDB = sanitizeAndDeduplicate(inMemoryDB);
      inMemoryDB._version = dbVersion;
      inMemoryDB._lastModified = lastModified;
      fs.writeFileSync(DB_FILE, JSON.stringify(inMemoryDB, null, 2), 'utf8');
    }
  } catch (err) {
    console.error('❌ Error reading database.json:', err);
    inMemoryDB = inMemoryDB || {};
  }
}

loadDBFromDisk();

// Debounced Async Disk Flush (Prevents I/O Bottleneck under 3000 Concurrent Users)
function scheduleDiskFlush() {
  if (saveScheduled) return;
  saveScheduled = true;
  setTimeout(async () => {
    saveScheduled = false;
    if (isSaving) {
      scheduleDiskFlush();
      return;
    }
    isSaving = true;
    try {
      const dataStr = JSON.stringify(inMemoryDB);
      const tmpFile = DB_FILE + '.tmp';
      await fs.promises.writeFile(tmpFile, dataStr, 'utf8');
      await fs.promises.rename(tmpFile, DB_FILE); // Atomic replace
    } catch (err) {
      console.error('❌ Disk flush error:', err);
    } finally {
      isSaving = false;
    }
  }, 300); // 300ms debounce
}

// Static File In-Memory Cache for High-Frequency Assets (Index, App, Tools)
const staticCache = new Map();
const staticInFlight = new Map();
let staticCacheBytes = 0;
const STATIC_CACHE_MAX_BYTES = 24 * 1024 * 1024;
const STATIC_CACHE_MAX_FILE_BYTES = 4 * 1024 * 1024;

async function getStaticAssetEntry(filePath, stats, contentType, isCompressible) {
  const cached = staticCache.get(filePath);
  if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
    // Touch LRU order
    staticCache.delete(filePath);
    staticCache.set(filePath, cached);
    return cached;
  }
  if (staticInFlight.has(filePath)) {
    return staticInFlight.get(filePath);
  }
  const loadP = (async () => {
    const rawBuf = await fs.promises.readFile(filePath);
    let gzipBuf = null;
    if (isCompressible) {
      gzipBuf = await new Promise((resolve) => {
        zlib.gzip(rawBuf, { level: 6 }, (err, gz) => resolve(err ? null : gz));
      });
    }
    const etag = `W/"${stats.size}-${Math.floor(stats.mtimeMs)}"`;
    const entrySize = rawBuf.length + (gzipBuf ? gzipBuf.length : 0);
    const entry = { mtimeMs: stats.mtimeMs, size: stats.size, etag, contentType, rawBuf, gzipBuf, entrySize };

    const prev = staticCache.get(filePath);
    if (prev) {
      staticCacheBytes = Math.max(0, staticCacheBytes - prev.entrySize);
      staticCache.delete(filePath);
    }
    while (staticCacheBytes + entrySize > STATIC_CACHE_MAX_BYTES && staticCache.size > 0) {
      const oldestKey = staticCache.keys().next().value;
      const oldest = staticCache.get(oldestKey);
      staticCacheBytes = Math.max(0, staticCacheBytes - (oldest ? oldest.entrySize : 0));
      staticCache.delete(oldestKey);
    }
    if (entrySize <= STATIC_CACHE_MAX_BYTES) {
      staticCache.set(filePath, entry);
      staticCacheBytes += entrySize;
    }
    return entry;
  })();
  staticInFlight.set(filePath, loadP);
  try {
    return await loadP;
  } finally {
    if (staticInFlight.get(filePath) === loadP) staticInFlight.delete(filePath);
  }
}

function getRequestBody(req, maxBytes = 50 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let body = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        reject(new Error('Payload Too Large'));
      } else {
        body.push(chunk);
      }
    });
    req.on('end', () => resolve(Buffer.concat(body)));
    req.on('error', reject);
  });
}

// =========================================================================
// 🛡️ LIVE EXAM PROCTORING ROOM ENGINE (SSE + VOICE ALERT RELAY)
// =========================================================================
const proctorRooms = new Map();
const proctorAudioCache = new Map(); // Lưu file audio tạm phục vụ phát loa hàng loạt (tránh nhúng Base64 vào 2000 gói JSON)
const proctorExamConfigCache = new Map(); // baseExamId -> { lateThresholdMinutes, openTime }

// Định kỳ giải phóng snapshot nặng sau khi học sinh đã nộp bài & dọn phòng thi cũ để bảo vệ RAM 512MB
const proctorCleanupTimer = setInterval(() => {
  const now = Date.now();
  proctorRooms.forEach((room, key) => {
    room.students.forEach(st => {
      if (st.status === 'submitted' && st.lastHeartbeat && (now - st.lastHeartbeat > 5 * 60 * 1000)) {
        st.lastSnapshot = null;
        st.dualCamSnapshot = null;
        if (Array.isArray(st.violations)) {
          st.violations.forEach(v => { if (v && v.snapshot) v.snapshot = null; });
        }
      }
    });
    const noTeachers = !room.teacherClients || room.teacherClients.size === 0;
    const noStudents = !room.studentClients || room.studentClients.size === 0;
    if (noTeachers && noStudents && room.createdAt && (now - room.createdAt > 8 * 3600 * 1000)) {
      let recentActivity = false;
      room.students.forEach(st => {
        if (st.lastHeartbeat && (now - st.lastHeartbeat < 2 * 3600 * 1000)) recentActivity = true;
      });
      if (!recentActivity) {
        if (room.flushTimer) { try { clearTimeout(room.flushTimer); } catch (e) {} }
        proctorRooms.delete(key);
      }
    }
  });
}, 120000);
if (proctorCleanupTimer.unref) proctorCleanupTimer.unref();

function getExamProctorRooms(examId) {
  const baseId = parseBaseExamId(examId);
  if (!baseId) return [];
  const prefix = `${baseId}::class::`;
  const list = [];
  proctorRooms.forEach((rm, key) => {
    if (key === baseId || key.startsWith(prefix)) list.push(rm);
  });
  return list;
}

function findProctorRoomAndStudent(examId, studentId, classId) {
  const baseId = parseBaseExamId(examId);
  const sid = String(studentId || '').trim();
  if (!baseId || !sid) return { room: null, st: null };
  const directKey = resolveProctorRoomId(examId, classId);
  const directRoom = proctorRooms.get(directKey);
  if (directRoom && directRoom.students.has(sid)) {
    return { room: directRoom, st: directRoom.students.get(sid) };
  }
  const rooms = getExamProctorRooms(baseId);
  for (const rm of rooms) {
    if (rm.students.has(sid)) {
      return { room: rm, st: rm.students.get(sid) };
    }
  }
  return { room: directRoom || proctorRooms.get(baseId) || null, st: null };
}

function getOrCreateProctorRoom(examId, classId) {
  const id = resolveProctorRoomId(examId, classId);
  if (!id) return null;
  if (!proctorRooms.has(id)) {
    const baseExamId = parseBaseExamId(id);
    const derivedClass = id.includes('::class::') ? id.slice(id.indexOf('::class::') + 9) : (String(classId || '').trim() || '');
    const cachedCfg = proctorExamConfigCache.get(baseExamId) || {};
    proctorRooms.set(id, {
      examId: id,
      baseExamId,
      classId: derivedClass,
      lateThresholdMinutes: cachedCfg.lateThresholdMinutes !== undefined ? cachedCfg.lateThresholdMinutes : 5,
      openTime: cachedCfg.openTime || null,
      students: new Map(),
      teacherClients: new Set(),
      studentClients: new Map(),
      dirtyStudents: new Set(),
      flushTimer: null,
      createdAt: Date.now()
    });
  }
  return proctorRooms.get(id);
}

function serializeProctorRoom(room, opts = {}) {
  const now = Date.now();
  const roomSize = room.students.size;
  const includeSnapshots = opts.includeSnapshots !== undefined ? opts.includeSnapshots : (roomSize <= 150);
  const students = Array.from(room.students.values()).map(st =>
    serializeProctorStudent(st, now, { roomSize, examId: room.examId, includeSnapshots })
  );
  return {
    examId: room.examId,
    lateThresholdMinutes: room.lateThresholdMinutes,
    openTime: room.openTime,
    students,
    totalStudents: roomSize,
    recommendedIntervals: getRecommendedProctorIntervals(roomSize),
    lightMode: !includeSnapshots,
    serverTime: now
  };
}

function broadcastProctorTeachers(room, eventType, payload) {
  if (!room) return;
  const baseRoom = (room.baseExamId && room.examId !== room.baseExamId) ? proctorRooms.get(room.baseExamId) : null;
  const hasDirect = room.teacherClients && room.teacherClients.size > 0;
  const hasBase = baseRoom && baseRoom.teacherClients && baseRoom.teacherClients.size > 0 && eventType !== 'room_snapshot';
  if (!hasDirect && !hasBase) return;
  const msg = `event: ${eventType}\ndata: ${JSON.stringify(payload)}\n\n`;
  if (hasDirect) {
    room.teacherClients.forEach(clientRes => {
      try { clientRes.write(msg); } catch (e) {}
    });
  }
  if (hasBase) {
    baseRoom.teacherClients.forEach(clientRes => {
      try { clientRes.write(msg); } catch (e) {}
    });
  }
}

function queueProctorTeacherUpdate(room, st, forceImmediate = false) {
  if (!room || !st) return;
  const baseRoom = (room.baseExamId && room.examId !== room.baseExamId) ? proctorRooms.get(room.baseExamId) : null;
  const hasDirect = room.teacherClients && room.teacherClients.size > 0;
  const hasBase = baseRoom && baseRoom.teacherClients && baseRoom.teacherClients.size > 0;
  if (!hasDirect && !hasBase) return;
  const roomSize = room.students.size;
  if (forceImmediate || roomSize <= 100) {
    const serialized = serializeProctorStudent(st, Date.now(), {
      roomSize,
      examId: room.examId,
      includeSnapshots: roomSize <= 100
    });
    broadcastProctorTeachers(room, 'student_update', serialized);
    return;
  }
  if (!room.dirtyStudents) room.dirtyStudents = new Set();
  room.dirtyStudents.add(String(st.studentId));
  if (!room.flushTimer) {
    room.flushTimer = setTimeout(() => {
      room.flushTimer = null;
      const bRoom = (room.baseExamId && room.examId !== room.baseExamId) ? proctorRooms.get(room.baseExamId) : null;
      const directOpen = room.teacherClients && room.teacherClients.size > 0;
      const baseOpen = bRoom && bRoom.teacherClients && bRoom.teacherClients.size > 0;
      if (!directOpen && !baseOpen) {
        if (room.dirtyStudents) room.dirtyStudents.clear();
        return;
      }
      const now = Date.now();
      const batch = [];
      const curSize = room.students.size;
      room.dirtyStudents.forEach(sid => {
        const sObj = room.students.get(sid);
        if (sObj) {
          batch.push(serializeProctorStudent(sObj, now, {
            roomSize: curSize,
            examId: room.examId,
            includeSnapshots: false
          }));
        }
      });
      room.dirtyStudents.clear();
      if (batch.length > 0) {
        broadcastProctorTeachers(room, 'room_batch', {
          examId: room.examId,
          students: batch,
          totalStudents: curSize,
          serverTime: now
        });
      }
    }, 1500);
    if (room.flushTimer.unref) room.flushTimer.unref();
  }
}

function pushProctorStudentAlert(room, targetStudentId, alertObj) {
  if (!room) return 0;
  const targets = (targetStudentId === 'ALL')
    ? Array.from(room.students.keys())
    : [String(targetStudentId)];
  const baseRoom = (room.baseExamId && room.examId !== room.baseExamId) ? proctorRooms.get(room.baseExamId) : null;
  let deliveredCount = 0;

  targets.forEach(sid => {
    const st = room.students.get(sid);
    if (st) {
      if (!st.reminders) st.reminders = [];
      st.reminders.push({
        id: alertObj.id,
        mode: alertObj.mode,
        message: alertObj.message,
        teacherName: alertObj.teacherName,
        timestamp: alertObj.timestamp,
        ackedAt: null
      });
      if (st.reminders.length > 20) st.reminders.shift();

      if (!st.pendingAlerts) st.pendingAlerts = [];
      st.pendingAlerts.push(alertObj);
      if (st.pendingAlerts.length > 5) st.pendingAlerts.shift();
    }

    const msg = `event: proctor_alert\ndata: ${JSON.stringify(alertObj)}\n\n`;
    const clients = room.studentClients.get(sid);
    if (clients && clients.size > 0) {
      clients.forEach(cRes => {
        try { cRes.write(msg); deliveredCount++; } catch (e) {}
      });
    }
    const baseClients = baseRoom && baseRoom.studentClients && baseRoom.studentClients.get(sid);
    if (baseClients && baseClients.size > 0) {
      baseClients.forEach(cRes => {
        try { cRes.write(msg); deliveredCount++; } catch (e) {}
      });
    }
  });
  return deliveredCount;
}

async function readJsonBody(req, maxBytes = 4 * 1024 * 1024) {
  const raw = await getRequestBody(req, maxBytes);
  if (!raw || raw.length === 0) return {};
  return JSON.parse(raw.toString('utf8'));
}

function sendJson(res, statusCode, obj) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0'
  });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  if (req && typeof req.on === 'function') req.on('error', () => {});
  if (res && typeof res.on === 'function') res.on('error', () => {});
  const urlParts = req.url.split('?');
  const reqPath = urlParts[0];

  // Enable CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-file-name');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // =========================================================================
  // 🩺 RENDER CLOUD HEALTHCHECK (UptimeRobot GET & HEAD)
  // =========================================================================
  if (reqPath === '/health' || reqPath === '/api/health' || reqPath === '/ping') {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0'
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    res.end(JSON.stringify({ status: 'ok', version: dbVersion, uptime: process.uptime(), timestamp: Date.now() }));
    return;
  }

  // =========================================================================
  // 🎙️ API: TTS PROXY — Giọng Nữ Tiếng Việt Gốc (Bypass CORS cho Render)
  // Trình duyệt online không thể gọi translate.google.com trực tiếp (CORS)
  // Server làm proxy: fetch Google TTS → pipe audio về trình duyệt
  // =========================================================================
  if (reqPath === '/api/tts' && req.method === 'GET') {
    // urlParts[1] là phần query string (e.g. "lang=vi&text=Mời em lên bảng")
    const urlParams = new URLSearchParams(urlParts[1] || '');
    const text = urlParams.get('text') || '';
    const lang = urlParams.get('lang') || 'vi';
    console.log(`[TTS] lang=${lang} text="${text.slice(0, 50)}"`);
    if (!text.trim()) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Missing text');
      return;
    }
    const ttsUrl = `https://translate.google.com/translate_tts?ie=UTF-8&tl=${encodeURIComponent(lang)}&client=tw-ob&q=${encodeURIComponent(text.slice(0, 200))}`;
    const https = require('https');
    const ttsReq = https.get(ttsUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120',
        'Referer': 'https://translate.google.com/',
        'Accept': 'audio/mpeg,audio/*;q=0.9,*/*;q=0.8'
      }
    }, (ttsRes) => {
      console.log(`[TTS] Google response: ${ttsRes.statusCode} ${ttsRes.headers['content-type']}`);
      res.writeHead(ttsRes.statusCode || 200, {
        'Content-Type': ttsRes.headers['content-type'] || 'audio/mpeg',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-cache'
      });
      ttsRes.pipe(res);
    });
    ttsReq.on('error', (err) => {
      console.error('[TTS] Proxy error:', err.message);
      if (!res.headersSent) { res.writeHead(502); res.end('TTS proxy error'); }
    });
    ttsReq.setTimeout(10000, () => {
      ttsReq.destroy();
      console.error('[TTS] Timeout!');
      if (!res.headersSent) { res.writeHead(504); res.end('TTS timeout'); }
    });
    return;
  }

  // =========================================================================
  // API: Wireless Mobile Camera Streaming & QR Code Endpoint
  // =========================================================================
      if (reqPath === '/api/server-ip' && req.method === 'GET') {
    const ip = getLocalIP();
    const host = req.headers['x-forwarded-host'] || req.headers.host || `${ip}:${PORT}`;
    const proto = req.headers['x-forwarded-proto'] || (req.connection && req.connection.encrypted ? 'https' : 'http');
    const currentOrigin = `${proto}://${host}`;
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*'
    });
    res.end(JSON.stringify({
      ip: ip,
      port: PORT,
      url: `${currentOrigin}/mobile-cam.html`,
      plickersUrl: `${currentOrigin}/plickers-mobile.html`,
      appUrl: `${currentOrigin}/plickers-mobile.html`,
      localUrl: `${currentOrigin}/cai-dat-app.html`
    }));
    return;
  }

  // Real-time camera frames in memory
  if (!global.cameraStreamStore) {
    global.cameraStreamStore = {
      latestFrame: null,
      lastUpdate: 0,
      activeClients: new Set()
    };
  }

  if (reqPath === '/api/cam-stream/push' && req.method === 'POST') {
    try {
      const raw = await getRequestBody(req, 10 * 1024 * 1024);
      const data = JSON.parse(raw.toString('utf8'));
      global.cameraStreamStore.latestFrame = data.image;
      global.cameraStreamStore.lastUpdate = Date.now();
      
      global.cameraStreamStore.activeClients.forEach(clientRes => {
        try {
          clientRes.write(`data: ${JSON.stringify({ image: data.image, ts: global.cameraStreamStore.lastUpdate })}\n\n`);
        } catch(e) {}
      });

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    } catch(e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  if (reqPath === '/api/cam-stream/live' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*'
    });
    
    global.cameraStreamStore.activeClients.add(res);

    if (global.cameraStreamStore.latestFrame) {
      res.write(`data: ${JSON.stringify({ image: global.cameraStreamStore.latestFrame, ts: global.cameraStreamStore.lastUpdate })}\n\n`);
    }

    req.on('close', () => {
      global.cameraStreamStore.activeClients.delete(res);
    });
    return;
  }


  // =========================================================================
  // PLICKERS AI MOBILE SCANNER REAL-TIME SSE SYNC STORE
  // =========================================================================
  if (!global.plickersStreamStore) {
    global.plickersStreamStore = {
      activeClients: new Set(),
      currentState: {
        classId: '6A',
        questionIdx: 0,
        totalQuestions: 4,
        totalStudents: 40,
        scanned: {}
      }
    };
  }

  // Broadcast helper
  const broadcastPlickersEvent = (eventData) => {
    if (!global.plickersStreamStore) return;
    const payload = `data: ${JSON.stringify(eventData)}\n\n`;
    global.plickersStreamStore.activeClients.forEach(clientRes => {
      try {
        clientRes.write(payload);
      } catch(e) {}
    });
  };

  // SSE Stream Endpoint for Desktop & Mobile
  if (reqPath === '/api/plickers/events' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*'
    });

    global.plickersStreamStore.activeClients.add(res);

    // Send initial state
    res.write(`data: ${JSON.stringify({ type: 'state_update', ...global.plickersStreamStore.currentState })}\n\n`);

    req.on('close', () => {
      global.plickersStreamStore.activeClients.delete(res);
    });
    return;
  }

  // Mobile notifies that it has connected
  if (reqPath === '/api/plickers/phone-connected' && req.method === 'POST') {
    broadcastPlickersEvent({
      type: 'phone_connected',
      ts: Date.now()
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, connected: true }));
    return;
  }

  // Mobile pushes a scanned student card
  if (reqPath === '/api/plickers/scan' && req.method === 'POST') {
    try {
      const raw = await getRequestBody(req, 1024 * 1024);
      const data = JSON.parse(raw.toString('utf8'));
      
      broadcastPlickersEvent({
        type: 'scan_result',
        studentIndex: data.studentIndex,
        studentName: data.studentName,
        classId: data.classId,
        answer: data.answer,
        rawData: data.rawData,
        ts: Date.now()
      });

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    } catch(e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // Mobile sends a remote control action ('reveal' | 'next' | 'reset')
  if (reqPath === '/api/plickers/control' && req.method === 'POST') {
    try {
      const raw = await getRequestBody(req, 1024 * 1024);
      const data = JSON.parse(raw.toString('utf8'));
      
      broadcastPlickersEvent({
        type: 'control_action',
        action: data.action,
        ts: Date.now()
      });

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    } catch(e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // Desktop updates active question / class state
  if (reqPath === '/api/plickers/state' && req.method === 'POST') {
    try {
      const raw = await getRequestBody(req, 1024 * 1024);
      const data = JSON.parse(raw.toString('utf8'));
      
      Object.assign(global.plickersStreamStore.currentState, data);

      broadcastPlickersEvent({
        type: 'state_update',
        ...global.plickersStreamStore.currentState,
        ts: Date.now()
      });

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    } catch(e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // =========================================================================
  // 🛡️ API PHÒNG GIÁM SÁT THI REAL-TIME (/api/proctor/*)
  // =========================================================================
  if (reqPath === '/api/proctor/stream' && req.method === 'GET') {
    const params = new URLSearchParams(urlParts[1] || '');
    const examId = params.get('examId') || '';
    const classId = params.get('classId') || '';
    const role = params.get('role') || 'student';
    const studentId = params.get('studentId') || '';
    let room = null;
    if (role !== 'teacher' && studentId && !classId) {
      room = findProctorRoomAndStudent(examId, studentId, '').room;
    }
    if (!room) room = getOrCreateProctorRoom(examId, classId);
    if (!room) {
      sendJson(res, 400, { success: false, error: 'Missing examId' });
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': '*'
    });

    if (role === 'teacher') {
      room.teacherClients.add(res);
      res.write(`event: room_snapshot\ndata: ${JSON.stringify(serializeProctorRoom(room))}\n\n`);
    } else if (studentId) {
      if (!room.studentClients.has(studentId)) room.studentClients.set(studentId, new Set());
      room.studentClients.get(studentId).add(res);
      const st = room.students.get(studentId);
      if (st && Array.isArray(st.pendingAlerts) && st.pendingAlerts.length > 0) {
        st.pendingAlerts.forEach(al => {
          res.write(`event: proctor_alert\ndata: ${JSON.stringify(al)}\n\n`);
        });
      }
    }

    const pingTimer = setInterval(() => {
      try { res.write(': ping\n\n'); } catch (e) {}
    }, 20000);
    if (pingTimer.unref) pingTimer.unref();

    req.on('close', () => {
      clearInterval(pingTimer);
      if (role === 'teacher') {
        room.teacherClients.delete(res);
      } else if (studentId && room.studentClients.has(studentId)) {
        room.studentClients.get(studentId).delete(res);
      }
    });
    return;
  }

  if (reqPath === '/api/proctor/rooms-summary' && req.method === 'GET') {
    const params = new URLSearchParams(urlParts[1] || '');
    const examId = String(params.get('examId') || '').trim();
    const baseId = parseBaseExamId(examId);
    if (!baseId) { sendJson(res, 400, { success: false, error: 'Missing examId' }); return; }
    const now = Date.now();
    const rooms = getExamProctorRooms(baseId);
    const classMap = new Map();
    rooms.forEach(rm => {
      const ser = serializeProctorRoom(rm, { includeSnapshots: false });
      ser.students.forEach(s => {
        const cKey = String(rm.classId || s.classId || '').trim() || '_default';
        if (!classMap.has(cKey)) {
          classMap.set(cKey, { classId: cKey === '_default' ? '' : cKey, roomId: rm.examId, total: 0, online: 0, late: 0, violation: 0, submitted: 0, disconnected: 0, dualCam: 0 });
        }
        const stat = classMap.get(cKey);
        stat.total++;
        if (s.status === 'online') stat.online++;
        else if (s.status === 'disconnected') stat.disconnected++;
        else if (s.status === 'submitted') stat.submitted++;
        if (s.isLate) stat.late++;
        if (s.violationCount > 0) stat.violation++;
        if (s.dualCamConnected) stat.dualCam++;
      });
    });
    sendJson(res, 200, {
      success: true,
      examId: baseId,
      rooms: Array.from(classMap.values()),
      serverTime: now
    });
    return;
  }

  if (reqPath === '/api/proctor/room-state' && req.method === 'GET') {
    const params = new URLSearchParams(urlParts[1] || '');
    const examId = params.get('examId') || '';
    const classId = params.get('classId') || '';
    const light = params.get('light') === '1';
    const baseId = parseBaseExamId(examId);
    if (!baseId) { sendJson(res, 400, { success: false, error: 'Missing examId' }); return; }

    // If specific classId requested -> isolate strictly to that class room (~35-50 students)
    if (classId && classId !== 'all' && classId !== 'ALL') {
      const room = getOrCreateProctorRoom(examId, classId);
      const includeSnapshots = light ? false : (room.students.size <= 150);
      sendJson(res, 200, { success: true, ...serializeProctorRoom(room, { includeSnapshots }) });
      return;
    }

    // Aggregate across all class rooms belonging to this exam (preserving legacy behavior)
    const rooms = getExamProctorRooms(baseId);
    if (rooms.length === 0) {
      const room = getOrCreateProctorRoom(examId);
      const includeSnapshots = light ? false : (room.students.size <= 150);
      sendJson(res, 200, { success: true, ...serializeProctorRoom(room, { includeSnapshots }) });
      return;
    }
    const now = Date.now();
    let totalCount = 0;
    rooms.forEach(r => totalCount += r.students.size);
    const includeSnapshots = light ? false : (totalCount <= 150);
    const mergedStudents = [];
    rooms.forEach(rm => {
      const ser = serializeProctorRoom(rm, { includeSnapshots });
      ser.students.forEach(s => mergedStudents.push(s));
    });
    const cfg = proctorExamConfigCache.get(baseId) || {};
    const firstRoom = rooms[0];
    sendJson(res, 200, {
      success: true,
      examId: baseId,
      lateThresholdMinutes: cfg.lateThresholdMinutes !== undefined ? cfg.lateThresholdMinutes : firstRoom.lateThresholdMinutes,
      openTime: cfg.openTime || firstRoom.openTime,
      students: mergedStudents,
      totalStudents: totalCount,
      recommendedIntervals: getRecommendedProctorIntervals(totalCount),
      lightMode: !includeSnapshots,
      serverTime: now
    });
    return;
  }

  // Lazy binary JPEG snapshot server for 2000-student scalability (avoids sending 2000 Base64 strings in JSON)
  if (reqPath === '/api/proctor/snapshot' && req.method === 'GET') {
    const params = new URLSearchParams(urlParts[1] || '');
    const examId = String(params.get('examId') || '').trim();
    const classId = String(params.get('classId') || '').trim();
    const sid = String(params.get('studentId') || '').trim();
    const type = params.get('type') === 'dual' ? 'dual' : 'main';
    const found = findProctorRoomAndStudent(examId, sid, classId);
    const st = found ? found.st : null;
    const dataUrl = st ? (type === 'dual' ? st.dualCamSnapshot : st.lastSnapshot) : null;
    const decoded = dataUrl ? decodeBase64DataUrl(dataUrl) : null;
    if (!decoded) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('No snapshot');
      return;
    }
    res.writeHead(200, {
      'Content-Type': decoded.mimeType || 'image/jpeg',
      'Cache-Control': 'public, max-age=4',
      'Content-Length': decoded.buffer.length
    });
    res.end(decoded.buffer);
    return;
  }

  // Lazy cached binary audio file for 2000-student voice broadcasts
  if (reqPath === '/api/proctor/voice-audio' && req.method === 'GET') {
    const params = new URLSearchParams(urlParts[1] || '');
    const id = String(params.get('id') || '').trim();
    const cached = id ? proctorAudioCache.get(id) : null;
    const decoded = cached ? decodeBase64DataUrl(cached) : null;
    if (!decoded) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Audio not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': decoded.mimeType || 'audio/webm',
      'Cache-Control': 'public, max-age=300',
      'Content-Length': decoded.buffer.length
    });
    res.end(decoded.buffer);
    return;
  }

  if (reqPath === '/api/proctor/config' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const baseId = parseBaseExamId(body.examId);
      if (!baseId) { sendJson(res, 400, { success: false, error: 'Missing examId' }); return; }

      const prevCfg = proctorExamConfigCache.get(baseId) || { lateThresholdMinutes: 5, openTime: null };
      if (body.lateThresholdMinutes !== undefined) {
        prevCfg.lateThresholdMinutes = Math.max(0, Number(body.lateThresholdMinutes) || 0);
      }
      if (body.openTime) prevCfg.openTime = body.openTime;
      proctorExamConfigCache.set(baseId, prevCfg);

      const targetRooms = (body.classId && body.classId !== 'all' && body.classId !== 'ALL')
        ? [getOrCreateProctorRoom(baseId, body.classId)]
        : getExamProctorRooms(baseId);

      let primaryPayload = null;
      targetRooms.forEach(room => {
        room.lateThresholdMinutes = prevCfg.lateThresholdMinutes;
        if (prevCfg.openTime) room.openTime = prevCfg.openTime;
        room.students.forEach(st => {
          const info = computeLateInfo(st.joinedAt, room.openTime, room.lateThresholdMinutes);
          st.isLate = info.isLate;
          st.lateMinutes = info.lateMinutes;
        });
        const payload = serializeProctorRoom(room);
        broadcastProctorTeachers(room, 'room_snapshot', payload);
        if (!primaryPayload || (body.classId && room.classId === body.classId)) primaryPayload = payload;
      });
      sendJson(res, 200, { success: true, ...(primaryPayload || { examId: baseId, lateThresholdMinutes: prevCfg.lateThresholdMinutes, openTime: prevCfg.openTime, students: [] }) });
    } catch (e) {
      sendJson(res, 400, { success: false, error: e.message });
    }
    return;
  }

  if (reqPath === '/api/proctor/join' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const room = getOrCreateProctorRoom(body.examId, body.classId);
      const sid = String(body.studentId || '').trim();
      if (!room || !sid) { sendJson(res, 400, { success: false, error: 'Missing examId or studentId' }); return; }
      if (body.openTime && !room.openTime) room.openTime = body.openTime;
      const now = Date.now();
      const prev = room.students.get(sid);
      const joinedAt = (prev && prev.joinedAt) ? prev.joinedAt : now;
      const lateInfo = body.isPreviewMode
        ? { isLate: false, lateMinutes: 0 }
        : computeLateInfo(joinedAt, body.openTime || room.openTime, room.lateThresholdMinutes);

      const st = {
        studentId: sid,
        studentName: body.studentName || (prev && prev.studentName) || sid,
        classId: body.classId || (prev && prev.classId) || room.classId || '',
        status: 'online',
        joinedAt,
        lastHeartbeat: now,
        isLate: lateInfo.isLate,
        lateMinutes: lateInfo.lateMinutes,
        answeredCount: prev ? (prev.answeredCount || 0) : 0,
        totalCount: Number(body.totalCount) || (prev ? prev.totalCount : 0),
        violationCount: prev ? (prev.violationCount || 0) : 0,
        violations: prev ? (prev.violations || []) : [],
        lastSnapshot: prev ? prev.lastSnapshot : null,
        snapshotSeq: prev ? (prev.snapshotSeq || 0) : 0,
        camActive: !!body.camActive,
        micActive: !!body.micActive,
        dualCamLastSeen: prev ? (prev.dualCamLastSeen || null) : null,
        dualCamSnapshot: prev ? (prev.dualCamSnapshot || null) : null,
        dualCamSeq: prev ? (prev.dualCamSeq || 0) : 0,
        submittedAt: null,
        score: null,
        reminders: prev ? (prev.reminders || []) : [],
        pendingAlerts: prev ? (prev.pendingAlerts || []) : []
      };
      room.students.set(sid, st);
      const roomSize = room.students.size;
      const intervals = getRecommendedProctorIntervals(roomSize);
      const serialized = serializeProctorStudent(st, now, { roomSize, examId: room.examId, includeSnapshots: roomSize <= 100 });
      queueProctorTeacherUpdate(room, st);
      sendJson(res, 200, { success: true, roomId: room.examId, classId: st.classId, student: serialized, roomStudentCount: roomSize, recommendedIntervals: intervals });
    } catch (e) {
      sendJson(res, 400, { success: false, error: e.message });
    }
    return;
  }

  if (reqPath === '/api/proctor/heartbeat' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req, 1024 * 1024);
      const sid = String(body.studentId || '').trim();
      if (!body.examId || !sid) { sendJson(res, 400, { success: false }); return; }
      let { room, st } = findProctorRoomAndStudent(body.examId, sid, body.classId);
      if (!room) room = getOrCreateProctorRoom(body.examId, body.classId);
      const now = Date.now();
      if (!st) {
        st = {
          studentId: sid,
          studentName: body.studentName || sid,
          classId: body.classId || room.classId || '',
          status: 'online',
          joinedAt: now,
          lastHeartbeat: now,
          isLate: false,
          lateMinutes: 0,
          answeredCount: 0,
          totalCount: Number(body.totalCount) || 0,
          violationCount: 0,
          violations: [],
          lastSnapshot: null,
          snapshotSeq: 0,
          dualCamLastSeen: null,
          dualCamSnapshot: null,
          dualCamSeq: 0,
          reminders: [],
          pendingAlerts: []
        };
        room.students.set(sid, st);
      }
      if (st.status !== 'submitted') st.status = 'online';
      st.lastHeartbeat = now;
      if (body.answeredCount !== undefined) st.answeredCount = Number(body.answeredCount) || 0;
      if (body.totalCount !== undefined) st.totalCount = Number(body.totalCount) || st.totalCount;
      if (body.camActive !== undefined) st.camActive = !!body.camActive;
      if (body.micActive !== undefined) st.micActive = !!body.micActive;
      if (body.snapshot) {
        st.lastSnapshot = body.snapshot;
        st.snapshotSeq = (st.snapshotSeq || 0) + 1;
      }

      const roomSize = room.students.size;
      const intervals = getRecommendedProctorIntervals(roomSize);
      const serialized = serializeProctorStudent(st, now, { roomSize, examId: room.examId, includeSnapshots: false });
      queueProctorTeacherUpdate(room, st);
      const pendingAlerts = Array.isArray(st.pendingAlerts) ? st.pendingAlerts : [];
      sendJson(res, 200, {
        success: true,
        pendingAlerts,
        dualCamConnected: serialized.dualCamConnected,
        roomStudentCount: roomSize,
        recommendedIntervals: intervals
      });
    } catch (e) {
      sendJson(res, 400, { success: false, error: e.message });
    }
    return;
  }

  if (reqPath === '/api/proctor/violation' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req, 2 * 1024 * 1024);
      const sid = String(body.studentId || '').trim();
      if (!body.examId || !sid) { sendJson(res, 400, { success: false }); return; }
      let { room, st } = findProctorRoomAndStudent(body.examId, sid, body.classId);
      if (!room) room = getOrCreateProctorRoom(body.examId, body.classId);
      const now = Date.now();
      if (!st) {
        st = {
          studentId: sid,
          studentName: body.studentName || sid,
          classId: body.classId || room.classId || '',
          status: 'online',
          joinedAt: now,
          lastHeartbeat: now,
          isLate: false,
          lateMinutes: 0,
          answeredCount: 0,
          totalCount: 0,
          violationCount: 0,
          violations: [],
          lastSnapshot: null,
          snapshotSeq: 0,
          reminders: [],
          pendingAlerts: []
        };
        room.students.set(sid, st);
      }
      st.lastHeartbeat = now;
      st.violationCount = Math.max((st.violationCount || 0) + 1, Number(body.violationCount) || 0);
      const vEntry = {
        id: `viol_${now}_${Math.floor(Math.random() * 1000)}`,
        reason: body.reason || 'Vi phạm quy chế phòng thi',
        timestamp: body.timestamp || new Date().toISOString(),
        snapshot: body.snapshot || null
      };
      if (!st.violations) st.violations = [];
      st.violations.push(vEntry);
      if (st.violations.length > 15) {
        st.violations = st.violations.map((v, idx) => idx < st.violations.length - 8 ? { ...v, snapshot: null } : v);
      }
      if (body.snapshot) {
        st.lastSnapshot = body.snapshot;
        st.snapshotSeq = (st.snapshotSeq || 0) + 1;
      }

      const roomSize = room.students.size;
      const serialized = serializeProctorStudent(st, now, { roomSize, examId: room.examId, includeSnapshots: roomSize <= 100 });
      broadcastProctorTeachers(room, 'student_violation', { student: serialized, violation: vEntry });
      sendJson(res, 200, { success: true, student: serialized });
    } catch (e) {
      sendJson(res, 400, { success: false, error: e.message });
    }
    return;
  }

  if (reqPath === '/api/proctor/submit' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const sid = String(body.studentId || '').trim();
      if (!body.examId || !sid) { sendJson(res, 400, { success: false }); return; }
      const { room, st } = findProctorRoomAndStudent(body.examId, sid, body.classId);
      if (room && st) {
        st.status = 'submitted';
        st.submittedAt = body.submitTime || new Date().toISOString();
        st.score = body.score !== undefined ? body.score : st.score;
        if (body.totalCount !== undefined) st.answeredCount = Number(body.totalCount) || st.answeredCount;
        queueProctorTeacherUpdate(room, st);
      }
      sendJson(res, 200, { success: true });
    } catch (e) {
      sendJson(res, 400, { success: false, error: e.message });
    }
    return;
  }

  if (reqPath === '/api/proctor/voice-alert' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req, 4 * 1024 * 1024);
      const baseId = parseBaseExamId(body.examId);
      if (!baseId || !body.targetStudentId) {
        sendJson(res, 400, { success: false, error: 'Missing examId or targetStudentId' });
        return;
      }
      const alertId = `alt_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
      const isBroadcastAll = String(body.targetStudentId) === 'ALL';
      const isAllClasses = String(body.classId || '').trim() === 'ALL_CLASSES';

      let targetRooms = [];
      if (isBroadcastAll && (isAllClasses || !String(body.classId || '').trim())) {
        const allRms = getExamProctorRooms(baseId);
        targetRooms = allRms.length > 0 ? allRms : [getOrCreateProctorRoom(baseId)];
      } else if (!isBroadcastAll) {
        const found = findProctorRoomAndStudent(baseId, body.targetStudentId, body.classId);
        targetRooms = [found.room || getOrCreateProctorRoom(baseId, body.classId)];
      } else {
        targetRooms = [getOrCreateProctorRoom(baseId, body.classId)];
      }

      let totalRoomSize = 0;
      targetRooms.forEach(r => { totalRoomSize += r.students.size; });

      let audioUrl = null;
      let inlineAudio = null;
      if (body.audioDataUrl) {
        proctorAudioCache.set(alertId, body.audioDataUrl);
        if (proctorAudioCache.size > 30) {
          const oldestKey = proctorAudioCache.keys().next().value;
          proctorAudioCache.delete(oldestKey);
        }
        audioUrl = `/api/proctor/voice-audio?id=${encodeURIComponent(alertId)}`;
        if (!isBroadcastAll && totalRoomSize <= 20) {
          inlineAudio = body.audioDataUrl;
        }
      }

      let delivered = 0;
      targetRooms.forEach(room => {
        const alertObj = {
          id: alertId,
          examId: room.examId,
          targetStudentId: String(body.targetStudentId),
          mode: body.mode || (body.audioDataUrl ? 'voice' : 'tts'),
          message: body.message || '',
          audioDataUrl: inlineAudio,
          audioUrl,
          teacherName: body.teacherName || 'Giám thị phòng thi',
          timestamp: Date.now()
        };
        delivered += pushProctorStudentAlert(room, body.targetStudentId, alertObj);
        if (isBroadcastAll) {
          if (room.students.size <= 150) {
            broadcastProctorTeachers(room, 'room_snapshot', serializeProctorRoom(room));
          }
        } else {
          const targetSt = room.students.get(String(body.targetStudentId));
          if (targetSt) queueProctorTeacherUpdate(room, targetSt);
        }
      });
      sendJson(res, 200, { success: true, alertId, audioUrl, delivered, roomsReached: targetRooms.length });
    } catch (e) {
      sendJson(res, 400, { success: false, error: e.message });
    }
    return;
  }

  if (reqPath === '/api/proctor/ack' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const sid = String(body.studentId || '').trim();
      const alertId = String(body.alertId || '').trim();
      if (!body.examId || !sid) { sendJson(res, 400, { success: false }); return; }
      const { room, st } = findProctorRoomAndStudent(body.examId, sid, body.classId);
      if (room && st) {
        if (Array.isArray(st.pendingAlerts)) {
          st.pendingAlerts = st.pendingAlerts.filter(a => a.id !== alertId);
        }
        if (Array.isArray(st.reminders)) {
          const rem = st.reminders.find(r => r.id === alertId);
          if (rem) rem.ackedAt = Date.now();
        }
        queueProctorTeacherUpdate(room, st);
      }
      sendJson(res, 200, { success: true });
    } catch (e) {
      sendJson(res, 400, { success: false, error: e.message });
    }
    return;
  }

  if (reqPath === '/api/proctor/command' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      if (!body.examId || !body.targetStudentId || !body.action) {
        sendJson(res, 400, { success: false, error: 'Missing required fields' });
        return;
      }
      const found = findProctorRoomAndStudent(body.examId, body.targetStudentId, body.classId);
      const room = found.room || getOrCreateProctorRoom(body.examId, body.classId);
      const cmdObj = {
        id: `cmd_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
        examId: room.examId,
        targetStudentId: String(body.targetStudentId),
        mode: 'command',
        action: body.action, // 'force_submit'
        message: body.reason || 'Giám thị yêu cầu kết thúc bài thi ngay lập tức.',
        teacherName: body.teacherName || 'Giám thị phòng thi',
        timestamp: Date.now()
      };
      const delivered = pushProctorStudentAlert(room, body.targetStudentId, cmdObj);
      const targetSt = room.students.get(String(body.targetStudentId));
      if (targetSt) queueProctorTeacherUpdate(room, targetSt);
      sendJson(res, 200, { success: true, alertId: cmdObj.id, delivered });
    } catch (e) {
      sendJson(res, 400, { success: false, error: e.message });
    }
    return;
  }

  // Dual-Cam Phone Stream Frame (/api/proctor/dualcam/frame + legacy /api/stream_frame)
  if ((reqPath === '/api/proctor/dualcam/frame' || reqPath === '/api/stream_frame') && req.method === 'POST') {
    try {
      const body = await readJsonBody(req, 2 * 1024 * 1024);
      const examId = String(body.examId || body.room || '').trim();
      const rawCid = String(body.classId || body.cid || '').trim();
      const rawSid = String(body.studentId || body.sid || '').trim();
      const rawName = String(body.studentName || body.name || '').trim();
      const now = Date.now();
      let connected = false;
      let recommendedDualCamMs = 2500;

      if (examId) {
        let { room, st } = rawSid ? findProctorRoomAndStudent(examId, rawSid, rawCid) : { room: null, st: null };
        if (!room) room = getOrCreateProctorRoom(examId, rawCid);
        if (!st && rawName) {
          const candidateRooms = getExamProctorRooms(examId);
          for (const rm of (candidateRooms.length > 0 ? candidateRooms : [room])) {
            for (const candidate of rm.students.values()) {
              if (String(candidate.studentName || '').trim() === rawName) {
                room = rm;
                st = candidate;
                break;
              }
            }
            if (st) break;
          }
        }
        if (!st && rawSid && room) {
          st = {
            studentId: rawSid,
            studentName: rawName || rawSid,
            classId: rawCid || room.classId || '',
            status: 'online',
            joinedAt: now,
            lastHeartbeat: now,
            isLate: false,
            lateMinutes: 0,
            answeredCount: 0,
            totalCount: 0,
            violationCount: 0,
            violations: [],
            lastSnapshot: null,
            snapshotSeq: 0,
            dualCamLastSeen: now,
            dualCamSnapshot: body.image || body.frame || null,
            dualCamSeq: (body.image || body.frame) ? 1 : 0,
            reminders: [],
            pendingAlerts: []
          };
          room.students.set(rawSid, st);
        }
        if (st && room) {
          st.dualCamLastSeen = now;
          if (body.image || body.frame) {
            st.dualCamSnapshot = body.image || body.frame;
            st.dualCamSeq = (st.dualCamSeq || 0) + 1;
          }
          connected = true;
          recommendedDualCamMs = getRecommendedProctorIntervals(room.students.size).dualCamMs;
          queueProctorTeacherUpdate(room, st);
          const stuClients = room.studentClients && room.studentClients.get(String(st.studentId));
          if (stuClients && stuClients.size > 0) {
            const msg = `event: dualcam_status\ndata: ${JSON.stringify({ connected: true, lastSeen: now })}\n\n`;
            stuClients.forEach(c => { try { c.write(msg); } catch (e) {} });
          }
        }
      }
      sendJson(res, 200, { success: true, connected, recommendedDualCamMs, serverTime: now });
    } catch (e) {
      sendJson(res, 400, { success: false, error: e.message });
    }
    return;
  }

  // Dual-Cam Phone Connection Status Check
  if (reqPath === '/api/proctor/dualcam/status' && req.method === 'GET') {
    const params = new URLSearchParams(urlParts[1] || '');
    const examId = String(params.get('examId') || params.get('room') || '').trim();
    const classId = String(params.get('classId') || params.get('cid') || '').trim();
    const sid = String(params.get('studentId') || params.get('sid') || '').trim();
    const now = Date.now();
    const { room, st } = (examId && sid) ? findProctorRoomAndStudent(examId, sid, classId) : { room: null, st: null };
    const dualThreshold = room ? Math.max(20000, getRecommendedProctorIntervals(room.students.size).dualCamMs * 3) : 20000;
    const connected = !!(st && st.dualCamLastSeen && (now - st.dualCamLastSeen <= dualThreshold));
    sendJson(res, 200, {
      success: true,
      connected,
      lastSeen: st ? (st.dualCamLastSeen || null) : null,
      hasSnapshot: !!(st && st.dualCamSnapshot)
    });
    return;
  }

  // =========================================================================
  // 📄 API 0: Trích xuất nội dung chữ chuẩn Unicode từ tệp đề (.docx / .txt)
  // =========================================================================
  if (reqPath === '/api/extract-exam-file' && req.method === 'POST') {
    try {
      const rawBody = await getRequestBody(req, 30 * 1024 * 1024);
      let fileBuffer = rawBody;
      let originalName = decodeURIComponent(req.headers['x-file-name'] || 'exam_file');
      const contentType = req.headers['content-type'] || '';
      if (contentType.includes('application/json')) {
        const j = JSON.parse(rawBody.toString('utf8'));
        originalName = j.fileName || j.name || originalName;
        const b64 = String(j.dataBase64 || j.base64 || '');
        const cleanB64 = b64.includes('base64,') ? b64.split('base64,')[1] : b64;
        fileBuffer = Buffer.from(cleanB64, 'base64');
      }
      if (!fileBuffer || fileBuffer.length === 0) {
        sendJson(res, 400, { success: false, errorCode: 'EMPTY_FILE', error: 'Tệp tải lên bị rỗng.' });
        return;
      }

      const lower = String(originalName || '').toLowerCase();
      // Magic bytes check
      const isZip = fileBuffer.length >= 4 && fileBuffer[0] === 0x50 && fileBuffer[1] === 0x4B && fileBuffer[2] === 0x03 && fileBuffer[3] === 0x04;
      const isOle2 = fileBuffer.length >= 4 && fileBuffer[0] === 0xD0 && fileBuffer[1] === 0xCF && fileBuffer[2] === 0x11 && fileBuffer[3] === 0xE0;
      const isPdf = fileBuffer.length >= 4 && fileBuffer.subarray(0, 4).toString('ascii') === '%PDF';

      if (isZip) {
        const resDocx = extractTextFromDocxBuffer(fileBuffer);
        if (resDocx.ok) {
          sendJson(res, 200, { success: true, extractorVersion: 5, format: 'docx', text: resDocx.text });
        } else {
          sendJson(res, 400, { success: false, ...resDocx });
        }
        return;
      }
      if (isOle2) {
        sendJson(res, 400, {
          success: false,
          errorCode: lower.endsWith('.xls') ? 'IS_XLS_BINARY' : 'LEGACY_DOC_BINARY',
          error: lower.endsWith('.xls')
            ? 'Tệp là Excel .xls.'
            : 'Tệp Word định dạng cũ (.doc nhị phân) không hỗ trợ đọc trực tiếp để tránh lỗi font. Thầy/Cô vui lòng mở tệp bằng Microsoft Word rồi chọn Lưu dưới dạng .docx (Word Document) hoặc .txt (UTF-8) và tải lại!'
        });
        return;
      }
      if (isPdf) {
        sendJson(res, 400, { success: false, errorCode: 'PDF_USE_CLIENT', error: 'Vui lòng đọc PDF qua pdfjsLib.' });
        return;
      }

      const txtRes = decodeSmartTextBuffer(fileBuffer);
      if (txtRes.ok) {
        sendJson(res, 200, { success: true, format: 'text', encoding: txtRes.encoding, text: txtRes.text });
      } else {
        sendJson(res, 400, { success: false, errorCode: txtRes.errorCode || 'DECODE_ERROR', error: txtRes.error });
      }
    } catch (e) {
      sendJson(res, 500, { success: false, errorCode: 'EXTRACT_EXCEPTION', error: e.message || 'Lỗi trích xuất tệp đề.' });
    }
    return;
  }

  // =========================================================================
  // 🤖 API 0B: AI Nhận Diện Đáp Án Đúng Cho Câu Hỏi Chưa Có Đáp Án (/api/ai/detect-answers)
  // =========================================================================
  if (reqPath === '/api/ai/detect-answers' && req.method === 'POST') {
    try {
      const rawBody = await getRequestBody(req, 15 * 1024 * 1024);
      const payload = JSON.parse(rawBody.toString('utf8') || '{}');
      const inputQuestions = Array.isArray(payload.questions) ? payload.questions : [];
      const subjectId = String(payload.subjectId || 'toan');
      const grade = parseInt(payload.grade, 10) || 6;
      const geminiKey = String(payload.apiKey || req.headers['x-gemini-key'] || process.env.GEMINI_API_KEY || '').trim();
      const openaiKey = String(process.env.OPENAI_API_KEY || '').trim();
      const bankRefs = (inMemoryDB && Array.isArray(inMemoryDB.questions)) ? inMemoryDB.questions : [];

      let questionsOut = inputQuestions.map(q => ({ ...q }));
      let engineUsed = 'offline_ai';

      const unkeyedIndices = [];
      questionsOut.forEach((q, idx) => {
        if (q && !q.hasExplicitKey && (q.type || 'trac_nghiem') !== 'tu_luan') {
          unkeyedIndices.push(idx);
        }
      });

      // Tier 1: Cloud LLM when GEMINI_API_KEY / API key is available
      if (unkeyedIndices.length > 0 && geminiKey && typeof fetch === 'function') {
        try {
          const compactPromptItems = unkeyedIndices.slice(0, 50).map(idx => {
            const q = questionsOut[idx];
            return {
              idx,
              type: q.type || 'trac_nghiem',
              question: q.questionText,
              options: q.options || undefined,
              items: q.items ? q.items.map(it => it.text) : undefined
            };
          });
          const sysPrompt = [
            'Bạn là giáo viên giỏi chương trình THCS Việt Nam (GDPT 2018).',
            'Hãy xác định đáp án đúng nhất cho từng câu hỏi chưa có đáp án bên dưới.',
            'Trả về JSON array hợp lệ theo đúng mẫu:',
            '[{"idx":0,"correctAnswer":1,"explanation":"..."}] với trac_nghiem (0=A,1=B,2=C,3=D),',
            '[{"idx":1,"itemsCorrect":[true,false,true,false],"explanation":"..."}] với dung_sai,',
            '[{"idx":2,"shortAnswer":"40","explanation":"..."}] với tra_loi_ngan.',
            'Chỉ trả về JSON thuần, không markdown.',
            `Môn: ${subjectId}, Khối: ${grade}. Danh sách câu hỏi:`,
            JSON.stringify(compactPromptItems)
          ].join('\n');

          const ctrl = new AbortController();
          const tOut = setTimeout(() => ctrl.abort(), 14000);
          const gResp = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiKey)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: ctrl.signal,
              body: JSON.stringify({
                contents: [{ parts: [{ text: sysPrompt }] }],
                generationConfig: { temperature: 0.1, responseMimeType: 'application/json' }
              })
            }
          );
          clearTimeout(tOut);
          if (gResp.ok) {
            const gData = await gResp.json();
            const rawText = gData?.candidates?.[0]?.content?.parts?.[0]?.text || '';
            const cleanedJson = rawText.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
            const solvedList = JSON.parse(cleanedJson);
            if (Array.isArray(solvedList)) {
              engineUsed = 'gemini_ai';
              solvedList.forEach(ans => {
                const q = questionsOut[ans?.idx];
                if (!q || q.hasExplicitKey) return;
                const qType = q.type || 'trac_nghiem';
                if (qType === 'trac_nghiem' && Number.isInteger(ans.correctAnswer) && ans.correctAnswer >= 0 && ans.correctAnswer < (q.options?.length || 4)) {
                  q.correctAnswer = ans.correctAnswer;
                  q.hasExplicitKey = false;
                  q.answerSource = 'ai_gemini';
                  q.answerConfidence = 'high';
                  if (ans.explanation && !q.explanation) q.explanation = ans.explanation;
                } else if (qType === 'dung_sai' && Array.isArray(ans.itemsCorrect) && Array.isArray(q.items)) {
                  q.items = q.items.map((it, i) => ({
                    ...it,
                    isCorrect: ans.itemsCorrect[i] !== undefined ? !!ans.itemsCorrect[i] : it.isCorrect
                  }));
                  q.answerSource = 'ai_gemini';
                  q.answerConfidence = 'high';
                  if (ans.explanation && !q.explanation) q.explanation = ans.explanation;
                } else if (qType === 'tra_loi_ngan' && ans.shortAnswer !== undefined && String(ans.shortAnswer).trim()) {
                  q.correctAnswer = String(ans.shortAnswer).trim();
                  q.correctAnswerText = q.correctAnswer;
                  q.answerSource = 'ai_gemini';
                  q.answerConfidence = 'high';
                  if (ans.explanation && !q.explanation) q.explanation = ans.explanation;
                }
              });
            }
          }
        } catch (gemErr) {
          console.warn('Gemini AI detect fallback to offline solver:', gemErr.message);
        }
      } else if (unkeyedIndices.length > 0 && openaiKey && typeof fetch === 'function') {
        // Fallback OpenAI when OPENAI_API_KEY configured
        try {
          const compactPromptItems = unkeyedIndices.slice(0, 50).map(idx => ({
            idx, type: questionsOut[idx].type || 'trac_nghiem', question: questionsOut[idx].questionText, options: questionsOut[idx].options, items: questionsOut[idx].items ? questionsOut[idx].items.map(it => it.text) : undefined
          }));
          const ctrl = new AbortController();
          const tOut = setTimeout(() => ctrl.abort(), 14000);
          const oResp = await fetch('https://api.openai.com/v1/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${openaiKey}` },
            signal: ctrl.signal,
            body: JSON.stringify({
              model: 'gpt-4o-mini',
              temperature: 0.1,
              messages: [
                { role: 'system', content: 'Trả về JSON array [{"idx":number,"correctAnswer":0..3,"itemsCorrect":[bool],"shortAnswer":string,"explanation":string}] cho câu hỏi THCS GDPT 2018.' },
                { role: 'user', content: JSON.stringify(compactPromptItems) }
              ]
            })
          });
          clearTimeout(tOut);
          if (oResp.ok) {
            const oData = await oResp.json();
            const rawText = oData?.choices?.[0]?.message?.content || '';
            const cleanedJson = rawText.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
            const solvedList = JSON.parse(cleanedJson);
            if (Array.isArray(solvedList)) {
              engineUsed = 'openai_ai';
              solvedList.forEach(ans => {
                const q = questionsOut[ans?.idx];
                if (!q || q.hasExplicitKey) return;
                if ((q.type || 'trac_nghiem') === 'trac_nghiem' && Number.isInteger(ans.correctAnswer)) {
                  q.correctAnswer = ans.correctAnswer;
                  q.answerSource = 'ai_gemini';
                  q.answerConfidence = 'high';
                  if (ans.explanation && !q.explanation) q.explanation = ans.explanation;
                } else if (q.type === 'dung_sai' && Array.isArray(ans.itemsCorrect) && Array.isArray(q.items)) {
                  q.items = q.items.map((it, i) => ({ ...it, isCorrect: ans.itemsCorrect[i] !== undefined ? !!ans.itemsCorrect[i] : it.isCorrect }));
                  q.answerSource = 'ai_gemini';
                  q.answerConfidence = 'high';
                } else if (q.type === 'tra_loi_ngan' && ans.shortAnswer) {
                  q.correctAnswer = String(ans.shortAnswer).trim();
                  q.correctAnswerText = q.correctAnswer;
                  q.answerSource = 'ai_gemini';
                  q.answerConfidence = 'high';
                }
              });
            }
          }
        } catch (oErr) {}
      }

      // Tier 2: Offline AI Curriculum + Math + Fact Solver fills any remaining unsolved questions
      const remainingToSolve = questionsOut.map(q => (q && !q.hasExplicitKey && q.answerSource === 'ai_gemini') ? { ...q, hasExplicitKey: true } : q);
      const localRes = aiAnswerDetector.detectBatchLocal(remainingToSolve, { referenceQuestions: bankRefs, subjectId, grade });
      questionsOut = localRes.questions.map((q, idx) => {
        if (questionsOut[idx] && questionsOut[idx].answerSource === 'ai_gemini') {
          return { ...questionsOut[idx], hasExplicitKey: false };
        }
        return q;
      });

      sendJson(res, 200, { success: true, engine: engineUsed, questions: questionsOut, stats: localRes.stats });
    } catch (e) {
      sendJson(res, 500, { success: false, error: e.message || 'Lỗi AI nhận diện đáp án.' });
    }
    return;
  }

  // =========================================================================
  // API 1: File Upload (PDF, Word, PPTX, Video, Images) -> Save to /uploads/
  // =========================================================================
  if (reqPath === '/api/upload' && req.method === 'POST') {
    try {
      const rawBody = await getRequestBody(req, 100 * 1024 * 1024); // Up to 100MB
      let fileBuffer = null;
      let originalName = 'uploaded_file';
      let fileExt = '.bin';

      const contentType = req.headers['content-type'] || '';

      if (contentType.includes('application/json')) {
        const json = JSON.parse(rawBody.toString('utf8'));
        originalName = json.filename || json.name || 'file';
        const fileData = json.fileData || json.dataUrl || '';
        
        if (fileData.includes('base64,')) {
          fileBuffer = Buffer.from(fileData.split('base64,')[1], 'base64');
        } else {
          fileBuffer = Buffer.from(fileData, 'base64');
        }
      } else {
        originalName = decodeURIComponent(req.headers['x-file-name'] || 'uploaded_file');
        fileBuffer = rawBody;
      }

      if (!fileBuffer || fileBuffer.length === 0) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: false, message: 'Dữ liệu tệp không hợp lệ hoặc rỗng.' }));
        return;
      }

      const parsedExt = path.extname(originalName).toLowerCase();
      fileExt = parsedExt || '.bin';
      const baseName = path.basename(originalName, parsedExt);
      const safeName = `${sanitizeFilename(baseName)}_${Date.now()}${fileExt}`;
      const targetPath = path.join(UPLOADS_DIR, safeName);

      await fs.promises.writeFile(targetPath, fileBuffer);

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        success: true,
        url: `/uploads/${safeName}`,
        name: originalName,
        size: fileBuffer.length,
        ext: fileExt,
        uploadDate: new Date().toISOString()
      }));
    } catch (err) {
      console.error('API Upload error:', err);
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, message: err.message || 'Lỗi khi lưu tệp vào máy chủ.' }));
    }
    return;
  }

  // =========================================================================
  // API 2: High-Performance Central Database State (/api/db/state)
  // =========================================================================
  if (reqPath === '/api/db/state' && req.method === 'GET') {
    try {
      const snap = await getSerializedDbState();
      const ifNoneMatch = req.headers['if-none-match'];
      if (ifNoneMatch && ifNoneMatch === snap.etag) {
        res.writeHead(304, {
          'ETag': snap.etag,
          'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0'
        });
        res.end();
        return;
      }
      const acceptEncoding = req.headers['accept-encoding'] || '';
      if (acceptEncoding.includes('gzip') && snap.gzipBuf) {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Encoding': 'gzip',
          'Content-Length': snap.gzipBuf.length,
          'ETag': snap.etag,
          'Vary': 'Accept-Encoding',
          'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0'
        });
        res.end(snap.gzipBuf);
      } else {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': snap.jsonBuf.length,
          'ETag': snap.etag,
          'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0'
        });
        res.end(snap.jsonBuf);
      }
    } catch (err) {
      console.error('API Get State error:', err);
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // =========================================================================
  // API 2b: Real-time Central Database Version & Heartbeat (/api/db/version)
  // =========================================================================
  if (reqPath === '/api/db/version' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0'
    });
    const counts = {
      teachers: Array.isArray(inMemoryDB?.teachers) ? inMemoryDB.teachers.length : 0,
      classes: Array.isArray(inMemoryDB?.classesList) ? inMemoryDB.classesList.length : (Array.isArray(inMemoryDB?.classes) ? inMemoryDB.classes.length : 0),
      students: Array.isArray(inMemoryDB?.students) ? inMemoryDB.students.length : 0
    };
    res.end(JSON.stringify({
      version: dbVersion,
      lastModified: lastModified,
      counts: counts
    }));
    return;
  }

  // =========================================================================
  // API 3: Save Central Database State (/api/db/save)
  // =========================================================================
  if (reqPath === '/api/db/save' && req.method === 'POST') {
    try {
      const rawBody = await getRequestBody(req, 30 * 1024 * 1024);
      const jsonStr = rawBody.toString('utf8');
      const incomingState = JSON.parse(jsonStr); // Validate JSON

      const saveCheck = validateSaveGuard(inMemoryDB, dbVersion, lastModified, incomingState);
      if (saveCheck.blocked) {
        console.warn(`🛡️ Blocked stale/empty /api/db/save (incVer=${incomingState && incomingState._version}, srvVer=${dbVersion}, incStudents=${saveCheck.incCounts.students}, srvStudents=${saveCheck.curCounts.students})`);
        res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: false, conflict: true, reason: 'STALE_OR_EMPTY_OVERWRITE_BLOCKED', version: dbVersion, timestamp: lastModified }));
        return;
      }

      if (incomingState && typeof incomingState === 'object') {
        delete incomingState._forceOverwrite;
        delete incomingState._allowEmptyServerSave;
      }
      inMemoryDB = sanitizeAndDeduplicate(incomingState);
      if (serverHasCoreData(inMemoryDB) && inMemoryDB._clearedAt && (!inMemoryDB._lastModified || inMemoryDB._lastModified >= inMemoryDB._clearedAt)) {
        delete inMemoryDB._clearedAt;
      }
      dbVersion++;
      lastModified = Date.now();
      inMemoryDB._version = dbVersion;
      inMemoryDB._lastModified = lastModified;
      invalidateDbStateCache();

      scheduleDiskFlush(); // Non-blocking async persistence

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: true, version: dbVersion, timestamp: lastModified }));
    } catch (err) {
      console.error('API Save State error:', err);
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // =========================================================================
  // API 3b: Clear / Reset Core Database (/api/db/clear)
  // =========================================================================
  if (reqPath === '/api/db/clear' && req.method === 'POST') {
    try {
      if (inMemoryDB) {
        clearCoreStateFields(inMemoryDB);
        dbVersion++;
        lastModified = Date.now();
        inMemoryDB._version = dbVersion;
        inMemoryDB._lastModified = lastModified;
        invalidateDbStateCache();
        scheduleDiskFlush();
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: true, version: dbVersion, timestamp: lastModified }));
    } catch (err) {
      console.error('API Clear State error:', err);
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // =========================================================================
  // API 4: Fast Concurrent Submission Endpoint (/api/db/submit-exam)
  // =========================================================================
  if (reqPath === '/api/db/submit-exam' && req.method === 'POST') {
    try {
      const rawBody = await getRequestBody(req, 5 * 1024 * 1024);
      const payload = JSON.parse(rawBody.toString('utf8') || '{}');
      const attempt = (payload && payload.attempt && typeof payload.attempt === 'object') ? payload.attempt : payload;

      if (!inMemoryDB) inMemoryDB = {};
      if (!Array.isArray(inMemoryDB.examAttempts)) inMemoryDB.examAttempts = [];
      if (attempt && typeof attempt === 'object') {
        const aId = attempt.id ? String(attempt.id) : '';
        const existIdx = aId ? inMemoryDB.examAttempts.findIndex(a => a && String(a.id) === aId) : -1;
        if (existIdx !== -1) {
          inMemoryDB.examAttempts[existIdx] = { ...inMemoryDB.examAttempts[existIdx], ...attempt };
        } else {
          inMemoryDB.examAttempts.unshift(attempt);
        }
      }
      if (payload && payload.gradebookUpdate) {
        applyServerGradebookUpdate(inMemoryDB, payload.gradebookUpdate);
      }

      dbVersion++;
      lastModified = Date.now();
      inMemoryDB._version = dbVersion;
      inMemoryDB._lastModified = lastModified;
      invalidateDbStateCache();
      scheduleDiskFlush();

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: true, attemptId: attempt && attempt.id, version: dbVersion, timestamp: lastModified }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // =========================================================================
  // API 4b: Fast Concurrent Assignment Submission Endpoint (/api/db/submit-assignment)
  // =========================================================================
  if (reqPath === '/api/db/submit-assignment' && req.method === 'POST') {
    try {
      const rawBody = await getRequestBody(req, 10 * 1024 * 1024);
      const payload = JSON.parse(rawBody.toString('utf8') || '{}');
      const sub = (payload && payload.submission && typeof payload.submission === 'object') ? payload.submission : payload;

      if (!inMemoryDB) inMemoryDB = {};
      if (!Array.isArray(inMemoryDB.submissions)) inMemoryDB.submissions = [];
      if (sub && typeof sub === 'object') {
        const idx = inMemoryDB.submissions.findIndex(s =>
          s && ((sub.id && String(s.id) === String(sub.id)) ||
                (sub.assignmentId && sub.studentId && s.assignmentId === sub.assignmentId && s.studentId === sub.studentId))
        );
        if (idx !== -1) {
          inMemoryDB.submissions[idx] = { ...inMemoryDB.submissions[idx], ...sub };
        } else {
          inMemoryDB.submissions.push(sub);
        }
      }

      dbVersion++;
      lastModified = Date.now();
      inMemoryDB._version = dbVersion;
      inMemoryDB._lastModified = lastModified;
      invalidateDbStateCache();
      scheduleDiskFlush();

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: true, submissionId: sub && sub.id, version: dbVersion, timestamp: lastModified }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // =========================================================================
  // API 5: Backup Export (/api/backup)
  // =========================================================================
  if (reqPath === '/api/backup' && req.method === 'GET') {
    try {
      const dataStr = JSON.stringify(inMemoryDB || {}, null, 2);
      const dateStr = new Date().toISOString().slice(0, 10);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="THCS_LMS_BACKUP_${dateStr}.json"`
      });
      res.end(dataStr);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Lỗi sao lưu: ' + err.message);
    }
    return;
  }

  // =========================================================================
  // ⚡ HIGH-SPEED STATIC ASSET SERVING WITH GZIP COMPRESSION & CACHING
  // =========================================================================
  let fileRelative = reqPath === '/' ? '/index.html' : reqPath;
  let decodedRel = '';
  try {
    decodedRel = decodeURIComponent(fileRelative);
  } catch (decErr) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('400 Bad Request');
    return;
  }
  let filePath = path.resolve(PUBLIC_DIR, decodedRel.replace(/^\/+/, ''));

  // Security check: prevent directory traversal
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('403 Forbidden');
    return;
  }

  let stats = null;
  try {
    stats = await fs.promises.stat(filePath);
  } catch (err) {
    stats = null;
  }
  if (!stats || !stats.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
    return;
  }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const isCompressible = COMPRESSIBLE_TYPES.has(contentType);
    const acceptEncoding = req.headers['accept-encoding'] || '';

    // Video / PDF streaming
    const range = req.headers.range;
    if (range && (ext === '.mp4' || ext === '.pdf' || ext === '.webm' || ext === '.mov')) {
      const parts = range.replace(/bytes=/, "").split("-");
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : stats.size - 1;
      const chunksize = (end - start) + 1;
      const fileStream = fs.createReadStream(filePath, { start, end });

      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${stats.size}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunksize,
        'Content-Type': contentType,
        'Access-Control-Allow-Origin': '*'
      });
      fileStream.pipe(res);
      return;
    }

    const isUploadAsset = reqPath.startsWith('/uploads/');
    const hasVersionQuery = !!(urlParts[1] && /(?:^|&)v=/.test(urlParts[1]));
    const cacheHeader = (ext === '.html')
      ? 'no-cache, must-revalidate'
      : (hasVersionQuery || (ext !== '.js' && ext !== '.html'))
        ? 'public, max-age=86400'
        : 'public, max-age=300, stale-while-revalidate=60';

    if (req.method === 'HEAD') {
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': stats.size,
        'Cache-Control': cacheHeader,
        'Access-Control-Allow-Origin': '*'
      });
      res.end();
      return;
    }

    if (!isUploadAsset && stats.size <= STATIC_CACHE_MAX_FILE_BYTES) {
      try {
        const entry = await getStaticAssetEntry(filePath, stats, contentType, isCompressible);
        if (req.headers['if-none-match'] === entry.etag) {
          res.writeHead(304, {
            'ETag': entry.etag,
            'Cache-Control': cacheHeader,
            'Access-Control-Allow-Origin': '*'
          });
          res.end();
          return;
        }
        if (isCompressible && acceptEncoding.includes('gzip') && entry.gzipBuf) {
          res.writeHead(200, {
            'Content-Type': contentType,
            'Content-Encoding': 'gzip',
            'Content-Length': entry.gzipBuf.length,
            'ETag': entry.etag,
            'Vary': 'Accept-Encoding',
            'Cache-Control': cacheHeader,
            'Access-Control-Allow-Origin': '*'
          });
          res.end(entry.gzipBuf);
        } else {
          res.writeHead(200, {
            'Content-Type': contentType,
            'Content-Length': entry.rawBuf.length,
            'ETag': entry.etag,
            'Cache-Control': cacheHeader,
            'Access-Control-Allow-Origin': '*'
          });
          res.end(entry.rawBuf);
        }
      } catch (cacheErr) {
        res.writeHead(500);
        res.end();
      }
      return;
    }

    // Large static files or /uploads/*: stream directly from disk without buffering RAM
    if (isCompressible && acceptEncoding.includes('gzip')) {
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Encoding': 'gzip',
        'Vary': 'Accept-Encoding',
        'Cache-Control': cacheHeader,
        'Access-Control-Allow-Origin': '*'
      });
      const rs = fs.createReadStream(filePath);
      const gz = zlib.createGzip({ level: 6 });
      rs.on('error', () => { try { res.end(); } catch (e) {} });
      gz.on('error', () => { try { res.end(); } catch (e) {} });
      rs.pipe(gz).pipe(res);
    } else {
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': stats.size,
        'Cache-Control': cacheHeader,
        'Access-Control-Allow-Origin': '*'
      });
      fs.createReadStream(filePath).pipe(res);
    }
});

// Render/Proxy Keep-Alive timeouts
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

server.listen(PORT, '0.0.0.0', () => {
  console.log(`====================================================`);
  console.log(` 🚀 THCS LMS High-Performance Render Server Ready!`);
  console.log(` Port:    ${PORT}`);
  console.log(` Gzip:    Enabled for High Concurrency (3000+ users)`);
  console.log(` Memory:  In-Memory Engine with Async Debounced Flush`);
  console.log(` Storage: ${UPLOADS_DIR}`);
  console.log(` Data:    ${DB_FILE}`);
  if (process.env.RENDER && !process.env.DATA_DIR) {
    console.warn(' ⚠️  WARNING: Running on Render without DATA_DIR Persistent Disk! Set DATA_DIR=/var/data/thcs-lms to keep server data across deploys/sleeps.');
  }
  console.log(`====================================================`);
});

function flushDBSyncOnExit(signal) {
  try {
    if (inMemoryDB && DB_FILE) {
      fs.writeFileSync(DB_FILE, JSON.stringify(inMemoryDB), 'utf8');
    }
  } catch (e) {}
  process.exit(0);
}
process.on('SIGTERM', () => flushDBSyncOnExit('SIGTERM'));
process.on('SIGINT', () => flushDBSyncOnExit('SIGINT'));
