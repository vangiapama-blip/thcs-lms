import type { Config } from '@netlify/functions';
import { getDbVersionMeta } from '../lib/netlify-store.mjs';
import { handlePreflight, jsonResponse, NO_STORE_HEADERS } from '../lib/http-helpers.mjs';

export const config: Config = {
  path: ['/health', '/api/health', '/ping']
};

export default async (req: Request) => {
  const pre = handlePreflight(req);
  if (pre) return pre;

  if (req.method === 'HEAD') {
    return new Response(null, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        ...NO_STORE_HEADERS
      }
    });
  }

  let dbVersion = 1;
  try {
    const meta = await getDbVersionMeta();
    dbVersion = meta.version;
  } catch {
    dbVersion = 0;
  }

  return jsonResponse({
    status: 'ok',
    platform: 'netlify',
    version: dbVersion,
    uptime: process.uptime(),
    timestamp: Date.now()
  });
};
