import type { Config } from '@netlify/functions';
import {
  clearDbState,
  getDbVersionMeta,
  getHydratedDbState,
  saveDbState,
  submitAssignmentSubmission,
  submitExamAttempt
} from '../lib/netlify-store.mjs';
import {
  CORS_HEADERS,
  getRequestPathname,
  handlePreflight,
  jsonResponse,
  largeJsonResponse,
  NO_STORE_HEADERS,
  readJsonBody,
  textResponse
} from '../lib/http-helpers.mjs';

export const config: Config = {
  path: [
    '/api/db/state',
    '/api/db/version',
    '/api/db/save',
    '/api/db/clear',
    '/api/db/submit-exam',
    '/api/db/submit-assignment',
    '/api/backup'
  ]
};

export default async (req: Request) => {
  const pre = handlePreflight(req);
  if (pre) return pre;

  const pathname = getRequestPathname(req);

  try {
    if (pathname === '/api/db/version' && req.method === 'GET') {
      const meta = await getDbVersionMeta();
      return jsonResponse({
        version: meta.version,
        lastModified: meta.lastModified,
        counts: meta.counts
      });
    }

    if (pathname === '/api/db/state' && req.method === 'GET') {
      const meta = await getDbVersionMeta();
      const ifNoneMatch = req.headers.get('if-none-match');
      if (ifNoneMatch && ifNoneMatch === meta.etag) {
        return new Response(null, {
          status: 304,
          headers: {
            ETag: meta.etag,
            ...NO_STORE_HEADERS
          }
        });
      }
      const snap = await getHydratedDbState();
      return largeJsonResponse(snap.state, 200, { ETag: snap.etag });
    }

    if (pathname === '/api/db/save' && req.method === 'POST') {
      const incomingState = await readJsonBody(req, 5.5 * 1024 * 1024);
      const res = await saveDbState(incomingState);
      if (!res.ok && res.conflict) {
        return jsonResponse({
          success: false,
          conflict: true,
          reason: res.reason,
          version: res.version,
          timestamp: res.timestamp
        }, 409);
      }
      return jsonResponse({
        success: true,
        version: res.version,
        timestamp: res.timestamp
      });
    }

    if (pathname === '/api/db/clear' && req.method === 'POST') {
      const res = await clearDbState();
      return jsonResponse({
        success: true,
        version: res.version,
        timestamp: res.timestamp
      });
    }

    if (pathname === '/api/db/submit-exam' && req.method === 'POST') {
      const payload = await readJsonBody(req, 5 * 1024 * 1024);
      const res = await submitExamAttempt(payload);
      return jsonResponse(res);
    }

    if (pathname === '/api/db/submit-assignment' && req.method === 'POST') {
      const payload = await readJsonBody(req, 5.5 * 1024 * 1024);
      const res = await submitAssignmentSubmission(payload);
      return jsonResponse(res);
    }

    if (pathname === '/api/backup' && req.method === 'GET') {
      const snap = await getHydratedDbState();
      const dateStr = new Date().toISOString().slice(0, 10);
      return largeJsonResponse(JSON.stringify(snap.state || {}, null, 2), 200, {
        'Content-Disposition': `attachment; filename="THCS_LMS_BACKUP_${dateStr}.json"`
      });
    }

    return textResponse('Method Not Allowed', 405, CORS_HEADERS);
  } catch (err: any) {
    const status = err?.statusCode === 413 ? 413 : 500;
    return jsonResponse({ success: false, error: err?.message || 'Database error' }, status);
  }
};
