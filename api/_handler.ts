import type { IncomingMessage, ServerResponse } from 'node:http';
import { getApiApp } from '../src/server/app.ts';

type VercelRequest = IncomingMessage & {
  url?: string;
  query?: Record<string, string | string[] | undefined>;
};

export default function vercelApiHandler(req: VercelRequest, res: ServerResponse) {
  let rawUrl = req.url || '/api';

  // Reconstruct original /api/* path when rewritten via vercel.json (?__nt_path=...)
  try {
    const parsed = new URL(rawUrl, 'http://localhost');
    const ntPath = parsed.searchParams.get('__nt_path');
    if (ntPath !== null) {
      parsed.searchParams.delete('__nt_path');
      const cleanPath = ntPath.replace(/^\/+/, '');
      const qs = parsed.searchParams.toString();
      rawUrl = `/api${cleanPath ? `/${cleanPath}` : ''}${qs ? `?${qs}` : ''}`;
    } else if (!parsed.pathname.startsWith('/api')) {
      rawUrl = `/api${parsed.pathname.startsWith('/') ? '' : '/'}${parsed.pathname}${parsed.search}`;
    } else if (parsed.pathname === '/api/index') {
      rawUrl = `/api${parsed.search}`;
    }
  } catch {
    if (!rawUrl.startsWith('/api')) {
      rawUrl = `/api${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
    }
  }

  req.url = rawUrl;

  const app = getApiApp();
  return app(req as any, res as any);
}
