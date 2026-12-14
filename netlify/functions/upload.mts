import path from 'node:path';
import type { Config, Context } from '@netlify/functions';
import docxExtractor from '../../lib/docx_extractor.js';
import lmsCore from '../../lib/lms_core.js';
import { getUploadsBlobStore } from '../lib/netlify-store.mjs';
import {
  CORS_HEADERS,
  getRequestPathname,
  handlePreflight,
  jsonResponse,
  textResponse
} from '../lib/http-helpers.mjs';

const { MIME_TYPES } = docxExtractor;
const { sanitizeFilename } = lmsCore;

export const config: Config = {
  path: ['/api/upload', '/uploads/*']
};

const MAX_UPLOAD_BYTES = 4.5 * 1024 * 1024;

export default async (req: Request, context: Context) => {
  const pre = handlePreflight(req);
  if (pre) return pre;

  const pathname = getRequestPathname(req);

  try {
    if (pathname === '/api/upload' && req.method === 'POST') {
      const contentType = req.headers.get('content-type') || '';
      let fileBuffer: Buffer | null = null;
      let originalName = 'uploaded_file';

      if (contentType.includes('application/json')) {
        const text = await req.text();
        if (Buffer.byteLength(text, 'utf8') > 6 * 1024 * 1024) {
          return jsonResponse({ success: false, message: 'Tệp tải lên vượt quá giới hạn 4.5 MB của máy chủ serverless.' }, 413);
        }
        const json = JSON.parse(text || '{}');
        originalName = json.filename || json.name || 'file';
        const fileData = String(json.fileData || json.dataUrl || '');
        const cleanB64 = fileData.includes('base64,') ? fileData.split('base64,')[1] : fileData;
        fileBuffer = Buffer.from(cleanB64, 'base64');
      } else {
        try {
          originalName = decodeURIComponent(req.headers.get('x-file-name') || 'uploaded_file');
        } catch {
          originalName = req.headers.get('x-file-name') || 'uploaded_file';
        }
        const arrBuf = await req.arrayBuffer();
        fileBuffer = Buffer.from(arrBuf);
      }

      if (!fileBuffer || fileBuffer.length === 0) {
        return jsonResponse({ success: false, message: 'Dữ liệu tệp không hợp lệ hoặc rỗng.' }, 400);
      }
      if (fileBuffer.length > MAX_UPLOAD_BYTES) {
        return jsonResponse({
          success: false,
          message: 'Dung lượng tệp sau giải mã vượt quá 4.5 MB (giới hạn tải lên qua Netlify Function).'
        }, 413);
      }

      const parsedExt = path.extname(originalName).toLowerCase();
      const fileExt = parsedExt || '.bin';
      const baseName = path.basename(originalName, parsedExt);
      const safeName = `${sanitizeFilename(baseName)}_${Date.now()}${fileExt}`;
      const mimeType = MIME_TYPES[fileExt] || 'application/octet-stream';
      const uploadDate = new Date().toISOString();

      const store = getUploadsBlobStore(context);
      await store.set(safeName, new Uint8Array(fileBuffer), {
        metadata: {
          originalName,
          contentType: mimeType,
          size: fileBuffer.length,
          uploadDate
        }
      });

      return jsonResponse({
        success: true,
        url: `/uploads/${safeName}`,
        name: originalName,
        size: fileBuffer.length,
        ext: fileExt,
        uploadDate
      });
    }

    if (pathname.startsWith('/uploads/') && (req.method === 'GET' || req.method === 'HEAD')) {
      let key = '';
      try {
        key = decodeURIComponent(pathname.slice('/uploads/'.length));
      } catch {
        return textResponse('400 Bad Request', 400);
      }
      if (!key || key.includes('..') || key.includes('/') || key.includes('\\')) {
        return textResponse('403 Forbidden', 403);
      }

      const store = getUploadsBlobStore(context);
      const ext = path.extname(key).toLowerCase();
      const rangeHeader = req.headers.get('range');

      if (rangeHeader && req.method === 'GET') {
        const entryBuf = await store.getWithMetadata(key, { type: 'arrayBuffer' });
        if (!entryBuf) return textResponse('404 Not Found', 404);
        const total = entryBuf.data.byteLength;
        const parts = rangeHeader.replace(/bytes=/i, '').split('-');
        const start = Math.max(0, parseInt(parts[0], 10) || 0);
        const end = parts[1] ? Math.min(total - 1, parseInt(parts[1], 10)) : total - 1;
        const slice = entryBuf.data.slice(start, end + 1);
        const contentType = String(entryBuf.metadata?.contentType || MIME_TYPES[ext] || 'application/octet-stream');
        return new Response(slice, {
          status: 206,
          headers: {
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(slice.byteLength),
            'Content-Type': contentType,
            ...CORS_HEADERS
          }
        });
      }

      const entry = await store.getWithMetadata(key, { type: 'stream' });
      if (!entry) return textResponse('404 Not Found', 404);

      const contentType = String(entry.metadata?.contentType || MIME_TYPES[ext] || 'application/octet-stream');
      const size = entry.metadata?.size;
      const headers: Record<string, string> = {
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=86400',
        ...CORS_HEADERS
      };
      if (size !== undefined && size !== null) headers['Content-Length'] = String(size);
      if (entry.etag) headers['ETag'] = entry.etag;

      if (req.method === 'HEAD') {
        return new Response(null, { status: 200, headers });
      }
      return new Response(entry.data as ReadableStream, { status: 200, headers });
    }

    return textResponse('Method Not Allowed', 405);
  } catch (err: any) {
    return jsonResponse({ success: false, message: err?.message || 'Lỗi xử lý tệp tải lên.' }, 500);
  }
};
