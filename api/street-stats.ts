import { NextRequest, NextResponse } from 'next/server';
import { trackGateChoice, trackBuildingVisit, getGateFunnel, getTopVisitedBuildings, type Pill } from '@/lib/streetStats';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const [gateFunnel, topBuildings] = await Promise.all([getGateFunnel(), getTopVisitedBuildings(10)]);
    return NextResponse.json({ gateFunnel, topBuildings });
  } catch (error) {
    console.error('Street stats fetch error:', error);
    return NextResponse.json({ gateFunnel: { red: 0, blue: 0 }, topBuildings: [] });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.slice(0, 128) : undefined;

    if (body.type === 'gate') {
      const pill: Pill | null = body.pill === 'red' || body.pill === 'blue' ? body.pill : null;
      if (!pill) return NextResponse.json({ error: 'Invalid pill' }, { status: 400 });
      await trackGateChoice(pill, sessionId);
      return NextResponse.json({ success: true });
    }

    if (body.type === 'visit') {
      const buildingId = typeof body.buildingId === 'string' ? body.buildingId : null;
      if (!buildingId) return NextResponse.json({ error: 'Invalid buildingId' }, { status: 400 });
      const title = typeof body.title === 'string' ? body.title.slice(0, 200) : undefined;
      await trackBuildingVisit(buildingId, title, sessionId);
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: 'Unknown type' }, { status: 400 });
  } catch (error) {
    console.error('Street stats track error:', error);
    return NextResponse.json({ success: true });
  }
}
