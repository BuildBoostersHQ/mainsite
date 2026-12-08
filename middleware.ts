// @ts-nocheck
// Vercel Routing Middleware. It only does one thing: when a client asks for Markdown with
// Accept: text/markdown, it answers with the page's Markdown copy (built into dist/md/ by build.js).
// Everything else, including every browser visit, continues to the normal static site untouched.
// The decisions live in lib/markdown-negotiation.js, which has the tests (tests/markdown-negotiation.test.js).
import { next } from '@vercel/functions';
import { handle } from './lib/markdown-negotiation.js';

// Skips the static files, the API, the Markdown copies and the private client links, so only page addresses run this.
export const config = {
  matcher: ['/((?!assets/|api/|md/|preview/|welcome/|start/|start-thank-you/|connect-domain/|key/|_vercel/|.*\\..*).*)'],
};

export default function middleware(request: Request) {
  return handle(request, { next, fetch });
}
