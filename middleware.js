// Vercel Routing Middleware: Markdown for AI agents.
//
// A request for a page that prefers Markdown (Accept: text/markdown, scored with q-values the way
// acceptmarkdown.com describes) gets the page's Markdown copy from dist/<page>.md, with
// Content-Type: text/markdown and Vary: Accept. An address with no page gets a Markdown 404.
// Every other request, which is every browser, passes straight through to the normal HTML.
// The work is in lib/agent-markdown.js, which the tests load directly.
import agentMarkdown from './lib/agent-markdown.js';

export const config = {
  // Page addresses only: not the API, not files with an extension (.md, .css, .jpg, .txt, .xml),
  // not Vercel's own paths.
  matcher: ['/((?!api/|assets/|images/|_vercel|.*\\.[a-zA-Z0-9]+$).*)'],
};

export default function middleware(request) {
  return agentMarkdown.handle(request, fetch);
}
