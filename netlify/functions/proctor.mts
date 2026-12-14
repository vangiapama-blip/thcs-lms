import type { Config } from '@netlify/functions';
import lmsCore from '../../lib/lms_core.js';
import {
  buildSerializedProctorRoom,
  computeLateInfo,
  findProctorRoomAndStudent,
  getExamProctorRooms,
  getOrCreateProctorRoom,
  getProctorAudio,
  getRealtimeChannel,
  getRecommendedProctorIntervals,
  getRoomStudentCount,
  getRoomStudents,
  parseBaseExamId,
  pushProctorAlertToTargets,
  requireDb,
  saveProctorAudio,
  updateRealtimeChannel,
  upsertProctorStudent
} from '../lib/netlify-store.mjs';
import {
  CORS_HEADERS,
  getRequestPathname,
  handlePreflight,
  jsonResponse,
  readJsonBody,
  textResponse
} from '../lib/http-helpers.mjs';

const { decodeBase64DataUrl, serializeProctorStudent } = lmsCore;

export const config: Config = {
  path: [
    '/api/proctor/*',
    '/api/stream_frame',
    '/api/cam-stream/*',
    '/api/plickers/*',
    '/api/remote_cmd',
    '/api/server-ip'
  ]
};

const DEFAULT_PLICKERS = {
  seq: 0,
  currentState: {
    classId: '6A',
    questionIdx: 0,
    totalQuestions: 4,
    totalStudents: 40,
    scanned: {}
  },
  events: []
};

async function appendPlickersEvent(eventPayload: Record<string, any>, statePatch?: Record<string, any>) {
  return updateRealtimeChannel('plickers', (cur: any) => {
    const base = cur && typeof cur === 'object' ? cur : {};
    const seq = (Number(base.seq) || 0) + 1;
    const currentState = {
      ...DEFAULT_PLICKERS.currentState,
      ...(base.currentState || {}),
      ...(statePatch || {})
    };
    const events = Array.isArray(base.events) ? base.events.slice(-39) : [];
    events.push({ seq, ...eventPayload, ts: Date.now() });
    return { seq, currentState, events };
  });
}

export default async (req: Request) => {
  const pre = handlePreflight(req);
  if (pre) return pre;

  const url = new URL(req.url);
  const reqPath = getRequestPathname(req);
  const params = url.searchParams;

  try {
    // -----------------------------------------------------------------------
    // 1. Origin / QR discovery
    // -----------------------------------------------------------------------
    if (reqPath === '/api/server-ip' && req.method === 'GET') {
      const host = req.headers.get('x-forwarded-host') || req.headers.get('host') || url.host;
      const proto = req.headers.get('x-forwarded-proto') || url.protocol.replace(':', '') || 'https';
      const currentOrigin = `${proto}://${host}`;
      return jsonResponse({
        ip: host.split(':')[0],
        port: 443,
        url: `${currentOrigin}/mobile-cam.html`,
        plickersUrl: `${currentOrigin}/plickers-mobile.html`,
        appUrl: `${currentOrigin}/plickers-mobile.html`,
        localUrl: `${currentOrigin}/cai-dat-app.html`
      });
    }

    // -----------------------------------------------------------------------
    // 2. Camera stream & remote control channels (Postgres polling compatible)
    // -----------------------------------------------------------------------
    if (reqPath === '/api/cam-stream/push' && req.method === 'POST') {
      const data = await readJsonBody(req, 4.5 * 1024 * 1024);
      await updateRealtimeChannel('cam_stream', () => ({
        image: data.image || null,
        ts: Date.now()
      }));
      return jsonResponse({ ok: true });
    }

    if (reqPath === '/api/cam-stream/latest' && req.method === 'GET') {
      const { data } = await getRealtimeChannel('cam_stream', { image: null, ts: 0 });
      return jsonResponse({ image: data.image || null, ts: data.ts || 0 });
    }

    if (reqPath === '/api/cam-stream/live' && req.method === 'GET') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (reqPath === '/api/remote_cmd' && req.method === 'POST') {
      const data = await readJsonBody(req, 512 * 1024);
      await updateRealtimeChannel('remote_cmd', () => ({ ...data, ts: Date.now() }));
      return jsonResponse({ ok: true });
    }

    if (reqPath === '/api/remote_cmd' && req.method === 'GET') {
      const { data } = await getRealtimeChannel('remote_cmd', {});
      return jsonResponse(data || {});
    }

    // -----------------------------------------------------------------------
    // 3. Plickers real-time card scanner state & events (polling fallback ready)
    // -----------------------------------------------------------------------
    if (reqPath === '/api/plickers/events' && req.method === 'GET') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (reqPath === '/api/plickers/state' && req.method === 'GET') {
      const since = Number(params.get('since') || 0);
      const { data } = await getRealtimeChannel('plickers', DEFAULT_PLICKERS);
      const allEvents = Array.isArray(data.events) ? data.events : [];
      const newEvents = since > 0 ? allEvents.filter((e: any) => Number(e.seq) > since) : allEvents.slice(-10);
      return jsonResponse({
        ok: true,
        seq: Number(data.seq) || 0,
        currentState: data.currentState || DEFAULT_PLICKERS.currentState,
        events: newEvents
      });
    }

    if (reqPath === '/api/plickers/phone-connected' && req.method === 'POST') {
      await appendPlickersEvent({ type: 'phone_connected' });
      return jsonResponse({ ok: true, connected: true });
    }

    if (reqPath === '/api/plickers/scan' && req.method === 'POST') {
      const data = await readJsonBody(req, 1024 * 1024);
      await appendPlickersEvent({
        type: 'scan_result',
        studentIndex: data.studentIndex,
        studentName: data.studentName,
        classId: data.classId,
        answer: data.answer,
        rawData: data.rawData
      });
      return jsonResponse({ ok: true });
    }

    if (reqPath === '/api/plickers/control' && req.method === 'POST') {
      const data = await readJsonBody(req, 512 * 1024);
      await appendPlickersEvent({
        type: 'control_action',
        action: data.action
      });
      return jsonResponse({ ok: true });
    }

    if (reqPath === '/api/plickers/state' && req.method === 'POST') {
      const data = await readJsonBody(req, 1024 * 1024);
      await appendPlickersEvent({ type: 'state_update', ...data }, data);
      return jsonResponse({ ok: true });
    }

    // -----------------------------------------------------------------------
    // 4. Live Exam Proctoring Rooms (/api/proctor/*)
    // -----------------------------------------------------------------------
    if (reqPath === '/api/proctor/stream' && req.method === 'GET') {
      const examId = params.get('examId') || '';
      if (!examId) return jsonResponse({ success: false, error: 'Missing examId' }, 400);
      // Serverless mode uses adaptive heartbeat/snapshot polling; 204 signals EventSource not to reconnect in a tight loop.
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (reqPath === '/api/proctor/rooms-summary' && req.method === 'GET') {
      const baseId = parseBaseExamId(params.get('examId') || '');
      if (!baseId) return jsonResponse({ success: false, error: 'Missing examId' }, 400);
      const now = Date.now();
      const rooms = await getExamProctorRooms(baseId);
      const classMap = new Map<string, any>();

      for (const rm of rooms) {
        const stuList = await getRoomStudents(rm.exam_id);
        const ser = buildSerializedProctorRoom(rm, stuList, { includeSnapshots: false });
        for (const s of ser.students) {
          const cKey = String(rm.class_id || s.classId || '').trim() || '_default';
          if (!classMap.has(cKey)) {
            classMap.set(cKey, {
              classId: cKey === '_default' ? '' : cKey,
              roomId: rm.exam_id,
              total: 0, online: 0, late: 0, violation: 0, submitted: 0, disconnected: 0, dualCam: 0
            });
          }
          const stat = classMap.get(cKey);
          stat.total++;
          if (s.status === 'online') stat.online++;
          else if (s.status === 'disconnected') stat.disconnected++;
          else if (s.status === 'submitted') stat.submitted++;
          if (s.isLate) stat.late++;
          if (s.violationCount > 0) stat.violation++;
          if (s.dualCamConnected) stat.dualCam++;
        }
      }

      return jsonResponse({
        success: true,
        examId: baseId,
        rooms: Array.from(classMap.values()),
        serverTime: now
      });
    }

    if (reqPath === '/api/proctor/room-state' && req.method === 'GET') {
      const examId = params.get('examId') || '';
      const classId = params.get('classId') || '';
      const light = params.get('light') === '1';
      const baseId = parseBaseExamId(examId);
      if (!baseId) return jsonResponse({ success: false, error: 'Missing examId' }, 400);

      if (classId && classId !== 'all' && classId !== 'ALL') {
        const room = await getOrCreateProctorRoom(examId, classId);
        const stuList = await getRoomStudents(room.exam_id);
        const includeSnapshots = light ? false : (stuList.length <= 150);
        return jsonResponse({ success: true, ...buildSerializedProctorRoom(room, stuList, { includeSnapshots }) });
      }

      const rooms = await getExamProctorRooms(baseId);
      if (rooms.length === 0) {
        const room = await getOrCreateProctorRoom(examId);
        const stuList = await getRoomStudents(room.exam_id);
        const includeSnapshots = light ? false : (stuList.length <= 150);
        return jsonResponse({ success: true, ...buildSerializedProctorRoom(room, stuList, { includeSnapshots }) });
      }

      const now = Date.now();
      const perRoomStudents = await Promise.all(rooms.map(rm => getRoomStudents(rm.exam_id)));
      const totalCount = perRoomStudents.reduce((sum, list) => sum + list.length, 0);
      const includeSnapshots = light ? false : (totalCount <= 150);
      const mergedStudents: any[] = [];
      rooms.forEach((rm, idx) => {
        const ser = buildSerializedProctorRoom(rm, perRoomStudents[idx], { includeSnapshots });
        ser.students.forEach((s: any) => mergedStudents.push(s));
      });
      const firstRoom = rooms[0];
      return jsonResponse({
        success: true,
        examId: baseId,
        lateThresholdMinutes: Number(firstRoom.late_threshold_minutes) || 0,
        openTime: firstRoom.open_time || null,
        students: mergedStudents,
        totalStudents: totalCount,
        recommendedIntervals: getRecommendedProctorIntervals(totalCount, { disableStudentSSE: true }),
        lightMode: !includeSnapshots,
        serverTime: now
      });
    }

    if (reqPath === '/api/proctor/snapshot' && req.method === 'GET') {
      const examId = String(params.get('examId') || '').trim();
      const classId = String(params.get('classId') || '').trim();
      const sid = String(params.get('studentId') || '').trim();
      const type = params.get('type') === 'dual' ? 'dual' : 'main';
      const { st } = await findProctorRoomAndStudent(examId, sid, classId);
      const dataUrl = st ? (type === 'dual' ? st.dualCamSnapshot : st.lastSnapshot) : null;
      const decoded = dataUrl ? decodeBase64DataUrl(dataUrl) : null;
      if (!decoded) return textResponse('No snapshot', 404);
      return new Response(decoded.buffer, {
        status: 200,
        headers: {
          'Content-Type': decoded.mimeType || 'image/jpeg',
          'Cache-Control': 'public, max-age=4',
          ...CORS_HEADERS
        }
      });
    }

    if (reqPath === '/api/proctor/voice-audio' && req.method === 'GET') {
      const id = String(params.get('id') || '').trim();
      const cached = id ? await getProctorAudio(id) : null;
      const decoded = cached ? decodeBase64DataUrl(cached) : null;
      if (!decoded) return textResponse('Audio not found', 404);
      return new Response(decoded.buffer, {
        status: 200,
        headers: {
          'Content-Type': decoded.mimeType || 'audio/webm',
          'Cache-Control': 'public, max-age=300',
          ...CORS_HEADERS
        }
      });
    }

    if (reqPath === '/api/proctor/config' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const baseId = parseBaseExamId(body.examId);
      if (!baseId) return jsonResponse({ success: false, error: 'Missing examId' }, 400);

      const db = requireDb();
      let targetRooms = (body.classId && body.classId !== 'all' && body.classId !== 'ALL')
        ? [await getOrCreateProctorRoom(baseId, body.classId)]
        : await getExamProctorRooms(baseId);
      if (targetRooms.length === 0) {
        targetRooms = [await getOrCreateProctorRoom(baseId, '')];
      }

      let primaryPayload = null;
      for (const room of targetRooms) {
        const nextLate = body.lateThresholdMinutes !== undefined
          ? Math.max(0, Number(body.lateThresholdMinutes) || 0)
          : (Number(room.late_threshold_minutes) || 0);
        const nextOpen = body.openTime || room.open_time || null;

        await db.pool.query(
          'UPDATE proctor_rooms SET late_threshold_minutes = $1, open_time = $2 WHERE exam_id = $3',
          [nextLate, nextOpen, room.exam_id]
        );
        room.late_threshold_minutes = nextLate;
        room.open_time = nextOpen;

        const stuList = await getRoomStudents(room.exam_id);
        for (const st of stuList) {
          const info = computeLateInfo(st.joinedAt, nextOpen, nextLate);
          if (st.isLate !== info.isLate || st.lateMinutes !== info.lateMinutes) {
            st.isLate = info.isLate;
            st.lateMinutes = info.lateMinutes;
            await upsertProctorStudent(room.exam_id, st);
          }
        }
        const payload = buildSerializedProctorRoom(room, stuList);
        if (!primaryPayload || (body.classId && room.class_id === body.classId)) primaryPayload = payload;
      }

      return jsonResponse({
        success: true,
        ...(primaryPayload || { examId: baseId, lateThresholdMinutes: 5, openTime: body.openTime || null, students: [] })
      });
    }

    if (reqPath === '/api/proctor/join' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const room = await getOrCreateProctorRoom(body.examId, body.classId);
      const sid = String(body.studentId || '').trim();
      if (!room || !sid) return jsonResponse({ success: false, error: 'Missing examId or studentId' }, 400);

      if (body.openTime && !room.open_time) {
        const db = requireDb();
        await db.pool.query('UPDATE proctor_rooms SET open_time = $1 WHERE exam_id = $2', [body.openTime, room.exam_id]);
        room.open_time = body.openTime;
      }

      const found = await findProctorRoomAndStudent(body.examId, sid, body.classId);
      const prev = found.st;
      const now = Date.now();
      const joinedAt = (prev && prev.joinedAt) ? prev.joinedAt : now;
      const lateInfo = body.isPreviewMode
        ? { isLate: false, lateMinutes: 0 }
        : computeLateInfo(joinedAt, body.openTime || room.open_time, Number(room.late_threshold_minutes) || 0);

      const st = {
        studentId: sid,
        studentName: body.studentName || (prev && prev.studentName) || sid,
        classId: body.classId || (prev && prev.classId) || room.class_id || '',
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

      await upsertProctorStudent(room.exam_id, st);
      const roomSize = await getRoomStudentCount(room.exam_id);
      const intervals = getRecommendedProctorIntervals(roomSize, { disableStudentSSE: true });
      const serialized = serializeProctorStudent(st, now, { roomSize, examId: room.exam_id, includeSnapshots: roomSize <= 100, disableStudentSSE: true });
      return jsonResponse({
        success: true,
        roomId: room.exam_id,
        classId: st.classId,
        student: serialized,
        roomStudentCount: roomSize,
        recommendedIntervals: intervals
      });
    }

    if (reqPath === '/api/proctor/heartbeat' && req.method === 'POST') {
      const body = await readJsonBody(req, 1.5 * 1024 * 1024);
      const sid = String(body.studentId || '').trim();
      if (!body.examId || !sid) return jsonResponse({ success: false }, 400);

      let { room, st } = await findProctorRoomAndStudent(body.examId, sid, body.classId);
      if (!room) room = await getOrCreateProctorRoom(body.examId, body.classId);
      const now = Date.now();
      if (!st) {
        st = {
          studentId: sid,
          studentName: body.studentName || sid,
          classId: body.classId || room.class_id || '',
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

      await upsertProctorStudent(room.exam_id, st);
      const roomSize = await getRoomStudentCount(room.exam_id);
      const intervals = getRecommendedProctorIntervals(roomSize, { disableStudentSSE: true });
      const serialized = serializeProctorStudent(st, now, { roomSize, examId: room.exam_id, includeSnapshots: false, disableStudentSSE: true });
      return jsonResponse({
        success: true,
        pendingAlerts: Array.isArray(st.pendingAlerts) ? st.pendingAlerts : [],
        dualCamConnected: serialized.dualCamConnected,
        roomStudentCount: roomSize,
        recommendedIntervals: intervals
      });
    }

    if (reqPath === '/api/proctor/violation' && req.method === 'POST') {
      const body = await readJsonBody(req, 2 * 1024 * 1024);
      const sid = String(body.studentId || '').trim();
      if (!body.examId || !sid) return jsonResponse({ success: false }, 400);

      let { room, st } = await findProctorRoomAndStudent(body.examId, sid, body.classId);
      if (!room) room = await getOrCreateProctorRoom(body.examId, body.classId);
      const now = Date.now();
      if (!st) {
        st = {
          studentId: sid,
          studentName: body.studentName || sid,
          classId: body.classId || room.class_id || '',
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
      }
      st.lastHeartbeat = now;
      st.violationCount = Math.max((st.violationCount || 0) + 1, Number(body.violationCount) || 0);
      const vEntry = {
        id: `viol_${now}_${Math.floor(Math.random() * 1000)}`,
        reason: body.reason || 'Vi phạm quy chế phòng thi',
        timestamp: body.timestamp || new Date().toISOString(),
        snapshot: body.snapshot || null
      };
      if (!Array.isArray(st.violations)) st.violations = [];
      st.violations.push(vEntry);
      if (st.violations.length > 15) {
        st.violations = st.violations.map((v: any, idx: number) => idx < st.violations.length - 8 ? { ...v, snapshot: null } : v);
      }
      if (body.snapshot) {
        st.lastSnapshot = body.snapshot;
        st.snapshotSeq = (st.snapshotSeq || 0) + 1;
      }

      await upsertProctorStudent(room.exam_id, st);
      const roomSize = await getRoomStudentCount(room.exam_id);
      const serialized = serializeProctorStudent(st, now, { roomSize, examId: room.exam_id, includeSnapshots: roomSize <= 100, disableStudentSSE: true });
      return jsonResponse({ success: true, student: serialized });
    }

    if (reqPath === '/api/proctor/submit' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const sid = String(body.studentId || '').trim();
      if (!body.examId || !sid) return jsonResponse({ success: false }, 400);
      const { room, st } = await findProctorRoomAndStudent(body.examId, sid, body.classId);
      if (room && st) {
        st.status = 'submitted';
        st.submittedAt = body.submitTime || new Date().toISOString();
        st.score = body.score !== undefined ? body.score : st.score;
        if (body.totalCount !== undefined) st.answeredCount = Number(body.totalCount) || st.answeredCount;
        await upsertProctorStudent(room.exam_id, st);
      }
      return jsonResponse({ success: true });
    }

    if (reqPath === '/api/proctor/voice-alert' && req.method === 'POST') {
      const body = await readJsonBody(req, 4 * 1024 * 1024);
      const baseId = parseBaseExamId(body.examId);
      if (!baseId || !body.targetStudentId) {
        return jsonResponse({ success: false, error: 'Missing examId or targetStudentId' }, 400);
      }

      const alertId = `alt_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
      const isBroadcastAll = String(body.targetStudentId) === 'ALL';
      const isAllClasses = String(body.classId || '').trim() === 'ALL_CLASSES';

      let targetRooms = [];
      if (isBroadcastAll && (isAllClasses || !String(body.classId || '').trim())) {
        const allRms = await getExamProctorRooms(baseId);
        targetRooms = allRms.length > 0 ? allRms : [await getOrCreateProctorRoom(baseId)];
      } else if (!isBroadcastAll) {
        const found = await findProctorRoomAndStudent(baseId, body.targetStudentId, body.classId);
        targetRooms = [found.room || await getOrCreateProctorRoom(baseId, body.classId)];
      } else {
        targetRooms = [await getOrCreateProctorRoom(baseId, body.classId)];
      }

      const counts = await Promise.all(targetRooms.map(r => getRoomStudentCount(r.exam_id)));
      const totalRoomSize = counts.reduce((s, c) => s + c, 0);

      let audioUrl = null;
      let inlineAudio = null;
      if (body.audioDataUrl) {
        await saveProctorAudio(alertId, body.audioDataUrl);
        audioUrl = `/api/proctor/voice-audio?id=${encodeURIComponent(alertId)}`;
        if (!isBroadcastAll && totalRoomSize <= 20) {
          inlineAudio = body.audioDataUrl;
        }
      }

      let delivered = 0;
      for (const room of targetRooms) {
        const alertObj = {
          id: alertId,
          examId: room.exam_id,
          targetStudentId: String(body.targetStudentId),
          mode: body.mode || (body.audioDataUrl ? 'voice' : 'tts'),
          message: body.message || '',
          audioDataUrl: inlineAudio,
          audioUrl,
          teacherName: body.teacherName || 'Giám thị phòng thi',
          timestamp: Date.now()
        };
        delivered += await pushProctorAlertToTargets(room.exam_id, body.targetStudentId, alertObj);
      }
      return jsonResponse({ success: true, alertId, audioUrl, delivered, roomsReached: targetRooms.length });
    }

    if (reqPath === '/api/proctor/ack' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const sid = String(body.studentId || '').trim();
      const alertId = String(body.alertId || '').trim();
      if (!body.examId || !sid) return jsonResponse({ success: false }, 400);
      const { room, st } = await findProctorRoomAndStudent(body.examId, sid, body.classId);
      if (room && st) {
        if (Array.isArray(st.pendingAlerts)) {
          st.pendingAlerts = st.pendingAlerts.filter((a: any) => a.id !== alertId);
        }
        if (Array.isArray(st.reminders)) {
          const rem = st.reminders.find((r: any) => r.id === alertId);
          if (rem) rem.ackedAt = Date.now();
        }
        await upsertProctorStudent(room.exam_id, st);
      }
      return jsonResponse({ success: true });
    }

    if (reqPath === '/api/proctor/command' && req.method === 'POST') {
      const body = await readJsonBody(req);
      if (!body.examId || !body.targetStudentId || !body.action) {
        return jsonResponse({ success: false, error: 'Missing required fields' }, 400);
      }
      const found = await findProctorRoomAndStudent(body.examId, body.targetStudentId, body.classId);
      const room = found.room || await getOrCreateProctorRoom(body.examId, body.classId);
      const cmdObj = {
        id: `cmd_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
        examId: room.exam_id,
        targetStudentId: String(body.targetStudentId),
        mode: 'command',
        action: body.action,
        message: body.reason || 'Giám thị yêu cầu kết thúc bài thi ngay lập tức.',
        teacherName: body.teacherName || 'Giám thị phòng thi',
        timestamp: Date.now()
      };
      const delivered = await pushProctorAlertToTargets(room.exam_id, body.targetStudentId, cmdObj);
      return jsonResponse({ success: true, alertId: cmdObj.id, delivered });
    }

    if ((reqPath === '/api/proctor/dualcam/frame' || reqPath === '/api/stream_frame') && req.method === 'POST') {
      const body = await readJsonBody(req, 2 * 1024 * 1024);
      const examId = String(body.examId || body.room || '').trim();
      const rawCid = String(body.classId || body.cid || '').trim();
      const rawSid = String(body.studentId || body.sid || '').trim();
      const rawName = String(body.studentName || body.name || '').trim();
      const now = Date.now();
      let connected = false;
      let recommendedDualCamMs = 3500;

      if (examId) {
        let { room, st } = rawSid ? await findProctorRoomAndStudent(examId, rawSid, rawCid) : { room: null, st: null };
        if (!room) room = await getOrCreateProctorRoom(examId, rawCid);

        if (!st && rawName) {
          const candidateRooms = await getExamProctorRooms(examId);
          for (const rm of (candidateRooms.length > 0 ? candidateRooms : [room])) {
            const stuList = await getRoomStudents(rm.exam_id);
            const matched = stuList.find((c: any) => String(c.studentName || '').trim() === rawName);
            if (matched) {
              room = rm;
              st = matched;
              break;
            }
          }
        }

        if (!st && rawSid && room) {
          st = {
            studentId: rawSid,
            studentName: rawName || rawSid,
            classId: rawCid || room.class_id || '',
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
        }

        if (st && room) {
          st.dualCamLastSeen = now;
          if (body.image || body.frame) {
            st.dualCamSnapshot = body.image || body.frame;
            st.dualCamSeq = (st.dualCamSeq || 0) + 1;
          }
          await upsertProctorStudent(room.exam_id, st);
          connected = true;
          const roomSize = await getRoomStudentCount(room.exam_id);
          recommendedDualCamMs = getRecommendedProctorIntervals(roomSize, { disableStudentSSE: true }).dualCamMs;
        }
      }
      return jsonResponse({ success: true, connected, recommendedDualCamMs, serverTime: now });
    }

    if (reqPath === '/api/proctor/dualcam/status' && req.method === 'GET') {
      const examId = String(params.get('examId') || params.get('room') || '').trim();
      const classId = String(params.get('classId') || params.get('cid') || '').trim();
      const sid = String(params.get('studentId') || params.get('sid') || '').trim();
      const now = Date.now();
      const { room, st } = (examId && sid) ? await findProctorRoomAndStudent(examId, sid, classId) : { room: null, st: null };
      const roomSize = room ? await getRoomStudentCount(room.exam_id) : 1;
      const dualThreshold = Math.max(20000, getRecommendedProctorIntervals(roomSize, { disableStudentSSE: true }).dualCamMs * 3);
      const connected = !!(st && st.dualCamLastSeen && (now - st.dualCamLastSeen <= dualThreshold));
      return jsonResponse({
        success: true,
        connected,
        lastSeen: st ? (st.dualCamLastSeen || null) : null,
        hasSnapshot: !!(st && st.dualCamSnapshot)
      });
    }

    return textResponse('Not Found', 404);
  } catch (err: any) {
    const status = err?.statusCode === 413 ? 413 : 400;
    return jsonResponse({ success: false, error: err?.message || 'Proctor endpoint error' }, status);
  }
};
