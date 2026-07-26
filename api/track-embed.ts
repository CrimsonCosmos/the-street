import { NextRequest, NextResponse } from 'next/server';
import { trackEmbedView } from '@/lib/embedAnalytics';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const path = typeof body.path === 'string' ? body.path.slice(0, 500) : '';
    if (path) await trackEmbedView(path);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Embed track error:', error);
    return NextResponse.json({ success: true });
  }
}
