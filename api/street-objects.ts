import { NextRequest, NextResponse } from 'next/server';
import { del } from '@vercel/blob';
import { rateLimit } from '@/lib/rate-limit';
import { upsertStreet3DObjectForIp, listStreet3DObjects, DAILY_UPLOAD_LIMIT } from '@/lib/street3DObjects';
import { upsertStreet3DObjectForIpAws, listStreet3DObjectsAws } from '@/lib/streetPresence/objectsStore';
import { verifyGlbMagicBytes, deletePlazaObject, objectUrlForKey } from '@/lib/streetPresence/objectsUpload';
import { broadcastPlazaUpdate } from '@/lib/streetPresence/plazaBroadcast';

export const dynamic = 'force-dynamic';

const DAILY_LIMIT_MESSAGE = `You've reached today's upload limit (${DAILY_UPLOAD_LIMIT} per day) - try again tomorrow.`;
const useAws = () => process.env.NEXT_PUBLIC_STREET_PRESENCE_BACKEND === 'aws';

function isValidBlobUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname.endsWith('.public.blob.vercel-storage.com');
  } catch {
    return false;
  }
}

export async function GET() {
  try {
    const objects = await (useAws() ? listStreet3DObjectsAws() : listStreet3DObjects());
    return NextResponse.json({ objects });
  } catch (error) {
    console.error('Street objects list error:', error);
    return NextResponse.json({ objects: [] });
  }
}

export async function POST(request: NextRequest) {
  try {
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
    const { blocked } = rateLimit('street-object-place', ip, 8, 10 * 60_000);
    if (blocked) {
      return NextResponse.json({ error: 'Too many placements, try again later' }, { status: 429 });
    }

    const body = await request.json();
    const safeName = typeof body.name === 'string' ? body.name.slice(0, 80) : undefined;

    if (useAws()) {
      const key = typeof body.key === 'string' ? body.key : '';
      if (!key.startsWith('street-objects/') || !key.endsWith('.glb')) {
        return NextResponse.json({ error: 'Invalid upload key' }, { status: 400 });
      }
      // The presigned POST's Conditions could only constrain size/content-type
      // metadata, not the actual bytes - verify the magic bytes now, same
      // security property as the Turso/Blob path's inline check, just at a
      // different point in the flow (see objectsUpload.ts's header comment).
      if (!(await verifyGlbMagicBytes(key))) {
        await deletePlazaObject(key);
        return NextResponse.json({ error: 'Not a valid .glb file' }, { status: 400 });
      }

      const modelUrl = objectUrlForKey(key);
      const { row, limited, previousS3Key } = await upsertStreet3DObjectForIpAws({ ip, modelUrl, s3Key: key, name: safeName });
      if (limited) {
        await deletePlazaObject(key); // this attempt never gets placed - don't leave it orphaned in S3
        return NextResponse.json({ error: DAILY_LIMIT_MESSAGE }, { status: 429 });
      }
      if (!row) {
        return NextResponse.json({ error: 'Failed to save placement' }, { status: 500 });
      }
      if (previousS3Key) {
        deletePlazaObject(previousS3Key).catch(() => {});
      }
      broadcastPlazaUpdate({ type: 'plaza-object', object: row }).catch((err) => console.error('Failed to broadcast plaza update:', err));
      return NextResponse.json({ object: row });
    }

    const modelUrl = typeof body.modelUrl === 'string' ? body.modelUrl : '';
    if (!isValidBlobUrl(modelUrl)) {
      return NextResponse.json({ error: 'Invalid modelUrl' }, { status: 400 });
    }

    const { row, limited, previousModelUrl } = await upsertStreet3DObjectForIp({ ip, modelUrl, name: safeName });
    if (limited) {
      return NextResponse.json({ error: DAILY_LIMIT_MESSAGE }, { status: 429 });
    }
    if (!row) {
      return NextResponse.json({ error: 'Failed to save placement' }, { status: 500 });
    }
    if (previousModelUrl) {
      // Best-effort: don't fail the request over cleanup of the replaced file.
      del(previousModelUrl).catch((err) => console.error('Failed to delete replaced street object blob:', err));
    }
    return NextResponse.json({ object: row });
  } catch (error) {
    console.error('Street object placement error:', error);
    return NextResponse.json({ error: 'Failed to save placement' }, { status: 500 });
  }
}
