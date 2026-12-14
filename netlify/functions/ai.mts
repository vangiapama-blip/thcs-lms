import type { Config } from '@netlify/functions';
import docxExtractor from '../../lib/docx_extractor.js';
import aiAnswerDetector from '../../ai_answer_detector.js';
import { getDb, getRuntimeEnv } from '../lib/netlify-store.mjs';
import {
  CORS_HEADERS,
  getRequestPathname,
  handlePreflight,
  jsonResponse,
  readJsonBody,
  textResponse
} from '../lib/http-helpers.mjs';

const { decodeSmartTextBuffer, extractTextFromDocxBuffer } = docxExtractor;

export const config: Config = {
  path: ['/api/extract-exam-file', '/api/ai/detect-answers', '/api/tts']
};

export default async (req: Request) => {
  const pre = handlePreflight(req);
  if (pre) return pre;

  const url = new URL(req.url);
  const reqPath = getRequestPathname(req);

  try {
    // -----------------------------------------------------------------------
    // 1. Vietnamese Google TTS proxy
    // -----------------------------------------------------------------------
    if (reqPath === '/api/tts' && req.method === 'GET') {
      const text = url.searchParams.get('text') || '';
      const lang = url.searchParams.get('lang') || 'vi';
      if (!text.trim()) return textResponse('Missing text', 400);

      const ttsUrl = `https://translate.google.com/translate_tts?ie=UTF-8&tl=${encodeURIComponent(lang)}&client=tw-ob&q=${encodeURIComponent(text.slice(0, 200))}`;
      const ttsRes = await fetch(ttsUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120',
          'Referer': 'https://translate.google.com/',
          'Accept': 'audio/mpeg,audio/*;q=0.9,*/*;q=0.8'
        },
        signal: AbortSignal.timeout(10000)
      });
      const buf = await ttsRes.arrayBuffer();
      return new Response(buf, {
        status: ttsRes.status || 200,
        headers: {
          'Content-Type': ttsRes.headers.get('content-type') || 'audio/mpeg',
          'Cache-Control': 'no-cache',
          ...CORS_HEADERS
        }
      });
    }

    // -----------------------------------------------------------------------
    // 2. Unicode DOCX / TXT extraction
    // -----------------------------------------------------------------------
    if (reqPath === '/api/extract-exam-file' && req.method === 'POST') {
      const contentType = req.headers.get('content-type') || '';
      let originalName = 'exam_file';
      try {
        originalName = decodeURIComponent(req.headers.get('x-file-name') || 'exam_file');
      } catch {
        originalName = req.headers.get('x-file-name') || 'exam_file';
      }

      let fileBuffer: Buffer;
      if (contentType.includes('application/json')) {
        const j = await readJsonBody(req, 6 * 1024 * 1024);
        originalName = j.fileName || j.name || originalName;
        const b64 = String(j.dataBase64 || j.base64 || '');
        const cleanB64 = b64.includes('base64,') ? b64.split('base64,')[1] : b64;
        fileBuffer = Buffer.from(cleanB64, 'base64');
      } else {
        fileBuffer = Buffer.from(await req.arrayBuffer());
      }

      if (!fileBuffer || fileBuffer.length === 0) {
        return jsonResponse({ success: false, errorCode: 'EMPTY_FILE', error: 'Tệp tải lên bị rỗng.' }, 400);
      }

      const lower = String(originalName || '').toLowerCase();
      const isZip = fileBuffer.length >= 4 && fileBuffer[0] === 0x50 && fileBuffer[1] === 0x4B && fileBuffer[2] === 0x03 && fileBuffer[3] === 0x04;
      const isOle2 = fileBuffer.length >= 4 && fileBuffer[0] === 0xD0 && fileBuffer[1] === 0xCF && fileBuffer[2] === 0x11 && fileBuffer[3] === 0xE0;
      const isPdf = fileBuffer.length >= 4 && fileBuffer.subarray(0, 4).toString('ascii') === '%PDF';

      if (isZip) {
        const resDocx = extractTextFromDocxBuffer(fileBuffer);
        if (resDocx.ok) {
          return jsonResponse({ success: true, extractorVersion: 5, format: 'docx', text: resDocx.text });
        }
        return jsonResponse({ success: false, ...resDocx }, 400);
      }
      if (isOle2) {
        return jsonResponse({
          success: false,
          errorCode: lower.endsWith('.xls') ? 'IS_XLS_BINARY' : 'LEGACY_DOC_BINARY',
          error: lower.endsWith('.xls')
            ? 'Tệp là Excel .xls.'
            : 'Tệp Word định dạng cũ (.doc nhị phân) không hỗ trợ đọc trực tiếp để tránh lỗi font. Thầy/Cô vui lòng mở tệp bằng Microsoft Word rồi chọn Lưu dưới dạng .docx (Word Document) hoặc .txt (UTF-8) và tải lại!'
        }, 400);
      }
      if (isPdf) {
        return jsonResponse({ success: false, errorCode: 'PDF_USE_CLIENT', error: 'Vui lòng đọc PDF qua pdfjsLib.' }, 400);
      }

      const txtRes = decodeSmartTextBuffer(fileBuffer);
      if (txtRes.ok) {
        return jsonResponse({ success: true, format: 'text', encoding: txtRes.encoding, text: txtRes.text });
      }
      return jsonResponse({ success: false, errorCode: txtRes.errorCode || 'DECODE_ERROR', error: txtRes.error }, 400);
    }

    // -----------------------------------------------------------------------
    // 3. AI Answer Detector (Gemini / Netlify AI Gateway / OpenAI / Offline solver)
    // -----------------------------------------------------------------------
    if (reqPath === '/api/ai/detect-answers' && req.method === 'POST') {
      const payload = await readJsonBody(req, 5.5 * 1024 * 1024);
      const inputQuestions = Array.isArray(payload.questions) ? payload.questions : [];
      const subjectId = String(payload.subjectId || 'toan');
      const grade = parseInt(payload.grade, 10) || 6;

      const geminiKey = String(payload.apiKey || req.headers.get('x-gemini-key') || getRuntimeEnv('GEMINI_API_KEY')).trim();
      const geminiBaseUrl = (getRuntimeEnv('GOOGLE_GEMINI_BASE_URL') || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
      const openaiKey = String(getRuntimeEnv('OPENAI_API_KEY')).trim();
      const openaiBaseUrl = (getRuntimeEnv('OPENAI_BASE_URL') || 'https://api.openai.com/v1').replace(/\/+$/, '');

      let bankRefs: any[] = [];
      try {
        const db = getDb();
        if (db) {
          const refRes = await db.pool.query("SELECT COALESCE(data->'questions', '[]'::jsonb) AS questions FROM lms_state WHERE id = 'main'");
          if (Array.isArray(refRes.rows[0]?.questions)) bankRefs = refRes.rows[0].questions;
        }
      } catch {}

      let questionsOut = inputQuestions.map((q: any) => ({ ...q }));
      let engineUsed = 'offline_ai';

      const unkeyedIndices: number[] = [];
      questionsOut.forEach((q: any, idx: number) => {
        if (q && !q.hasExplicitKey && (q.type || 'trac_nghiem') !== 'tu_luan') {
          unkeyedIndices.push(idx);
        }
      });

      const applyCloudSolvedList = (solvedList: any[], engineTag: string) => {
        engineUsed = engineTag;
        solvedList.forEach((ans: any) => {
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
            q.items = q.items.map((it: any, i: number) => ({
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
      };

      if (unkeyedIndices.length > 0 && geminiKey) {
        try {
          const compactPromptItems = unkeyedIndices.slice(0, 50).map(idx => {
            const q = questionsOut[idx];
            return {
              idx,
              type: q.type || 'trac_nghiem',
              question: q.questionText,
              options: q.options || undefined,
              items: q.items ? q.items.map((it: any) => it.text) : undefined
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

          const gResp = await fetch(`${geminiBaseUrl}/v1beta/models/gemini-2.5-flash:generateContent`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': geminiKey
            },
            signal: AbortSignal.timeout(14000),
            body: JSON.stringify({
              contents: [{ parts: [{ text: sysPrompt }] }],
              generationConfig: { temperature: 0.1, responseMimeType: 'application/json' }
            })
          });
          if (gResp.ok) {
            const gData = await gResp.json();
            const rawText = gData?.candidates?.[0]?.content?.parts?.[0]?.text || '';
            const cleanedJson = rawText.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
            const solvedList = JSON.parse(cleanedJson);
            if (Array.isArray(solvedList)) applyCloudSolvedList(solvedList, 'gemini_ai');
          }
        } catch (gemErr: any) {
          console.warn('Gemini AI detect fallback to offline solver:', gemErr?.message);
        }
      } else if (unkeyedIndices.length > 0 && openaiKey) {
        try {
          const compactPromptItems = unkeyedIndices.slice(0, 50).map(idx => ({
            idx,
            type: questionsOut[idx].type || 'trac_nghiem',
            question: questionsOut[idx].questionText,
            options: questionsOut[idx].options,
            items: questionsOut[idx].items ? questionsOut[idx].items.map((it: any) => it.text) : undefined
          }));
          const oResp = await fetch(`${openaiBaseUrl}/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${openaiKey}` },
            signal: AbortSignal.timeout(14000),
            body: JSON.stringify({
              model: 'gpt-4o-mini',
              temperature: 0.1,
              messages: [
                { role: 'system', content: 'Trả về JSON array [{"idx":number,"correctAnswer":0..3,"itemsCorrect":[bool],"shortAnswer":string,"explanation":string}] cho câu hỏi THCS GDPT 2018.' },
                { role: 'user', content: JSON.stringify(compactPromptItems) }
              ]
            })
          });
          if (oResp.ok) {
            const oData = await oResp.json();
            const rawText = oData?.choices?.[0]?.message?.content || '';
            const cleanedJson = rawText.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
            const solvedList = JSON.parse(cleanedJson);
            if (Array.isArray(solvedList)) applyCloudSolvedList(solvedList, 'openai_ai');
          }
        } catch {}
      }

      const remainingToSolve = questionsOut.map((q: any) => (q && !q.hasExplicitKey && q.answerSource === 'ai_gemini') ? { ...q, hasExplicitKey: true } : q);
      const localRes = aiAnswerDetector.detectBatchLocal(remainingToSolve, { referenceQuestions: bankRefs, subjectId, grade });
      questionsOut = localRes.questions.map((q: any, idx: number) => {
        if (questionsOut[idx] && questionsOut[idx].answerSource === 'ai_gemini') {
          return { ...questionsOut[idx], hasExplicitKey: false };
        }
        return q;
      });

      return jsonResponse({ success: true, engine: engineUsed, questions: questionsOut, stats: localRes.stats });
    }

    return textResponse('Method Not Allowed', 405);
  } catch (err: any) {
    return jsonResponse({ success: false, error: err?.message || 'AI endpoint error' }, 500);
  }
};
