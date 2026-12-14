/**
 * Shared HTTP / JSON / CORS / Stream response helpers for Netlify Functions.
 */

export const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-file-name, x-gemini-key, If-None-Match, Range'
};

export const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  ...CORS_HEADERS
};

export function handlePreflight(req) {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  return null;
}

export function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...NO_STORE_HEADERS,
      ...extraHeaders
    }
  });
}

export function textResponse(text, status = 200, extraHeaders = {}) {
  return new Response(text, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      ...CORS_HEADERS,
      ...extraHeaders
    }
  });
}

const STREAM_THRESHOLD_BYTES = 4 * 1024 * 1024;
const CHUNK_SIZE_BYTES = 256 * 1024;

export function largeJsonResponse(data, status = 200, extraHeaders = {}) {
  const jsonStr = typeof data === 'string' ? data : JSON.stringify(data);
  const bytes = new TextEncoder().encode(jsonStr);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    ...NO_STORE_HEADERS,
    ...extraHeaders
  };

  // Netlify Functions limit buffered responses to 6 MB and streamed responses to 20 MB.
  if (bytes.byteLength <= STREAM_THRESHOLD_BYTES) {
    return new Response(bytes, { status, headers });
  }

  let offset = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      const end = Math.min(offset + CHUNK_SIZE_BYTES, bytes.byteLength);
      controller.enqueue(bytes.subarray(offset, end));
      offset = end;
    }
  });
  return new Response(stream, { status, headers });
}

export async function readJsonBody(req, maxBytes = 5 * 1024 * 1024) {
  const text = await req.text();
  if (!text) return {};
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    const err = new Error('Payload Too Large');
    err.statusCode = 413;
    throw err;
  }
  return JSON.parse(text);
}

export function getRequestPathname(req) {
  return new URL(req.url).pathname;
}
