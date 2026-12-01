import { absolutizeLinks, source } from '@/lib/source';
import { llms } from 'fumadocs-core/source';

export const revalidate = false;

// Page links as absolute addresses: fumadocs writes them root-relative
// (/features/…, without the /docs basePath), which crawlers resolved
// against the site root (see absolutizeLinks).
export async function GET() {
  return new Response(absolutizeLinks(await llms(source).index()));
}
