import type { IncomingMessage, ServerResponse } from 'node:http';
import { getApiApp } from '../src/server/app.ts';

type VercelRequest = IncomingMessage & {
  url?: string;
  query?: Record<string, string | string[] | undefined>;
};

export default function vercelApiHandler(req: VercelRequest, res: ServerResponse) {
  let rawUrl = req.url || '/api';

  // Normalize path in case platform routing strips /api or forwards catch-all slug query
  if (!rawUrl.startsWith('/api')) {
    rawUrl = `/api${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
  }

  const qIdx = rawUrl.indexOf('?');
  const pathPart = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
  const queryPart = qIdx >= 0 ? rawUrl.slice(qIdx) : '';

  if (pathPart === '/api' || pathPart === '/api/' || pathPart === '/api/[...slug]') {
    const slugParam = req.query?.slug ?? req.query?.['...slug'];
    const segments = Array.isArray(slugParam)
      ? slugParam.filter(Boolean)
      : typeof slugParam === 'string' && slugParam
      ? slugParam.split('/').filter(Boolean)
      : [];
    if (segments.length > 0) {
      rawUrl = `/api/${segments.join('/')}${queryPart}`;
    }
  }

  req.url = rawUrl;

  const app = getApiApp();
  return app(req as any, res as any);
}
