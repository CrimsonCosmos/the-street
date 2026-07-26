import { NextRequest, NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rate-limit';
import { insertBuildingImage, listBuildingImages, listBuildingImagesForFace, countRecentPlacementsBySession } from '@/lib/buildingImages';
import { generateFillerBuildings, getFillerBuildingId, isFillerUploadEligibleFace, FILLER_MAX_IMAGE_FRACTION } from '@/components/snowCrashCity/fillerBuildings';
import { TRACK_HALF_LENGTH, DOWNTOWN_HALF_LENGTH } from '@/lib/streetContent';

export const dynamic = 'force-dynamic';

const OVERLAP_FREE_THRESHOLD = 2 / 3; // once a wall is this full, new placements may overlap existing ones

function isValidBlobUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname.endsWith('.public.blob.vercel-storage.com');
  } catch {
    return false;
  }
}

function rectsOverlap(a: { u: number; v: number; width: number; height: number }, b: { u: number; v: number; width: number; height: number }): boolean {
  return a.u < b.u + b.width && a.u + a.width > b.u && a.v < b.v + b.height && a.v + a.height > b.v;
}

// Server-side building lookup, deterministic from the same inputs the client
// uses to build the wireframe filler skyline (fillerBuildings.ts has zero
// DOM/THREE imports so it's safe to call here too) - visitor uploads target
// filler buildings, not content buildings. Never trust client-supplied
// dimensions for the size cap.
function findFillerBuildingById(buildingId: string) {
  const buildings = generateFillerBuildings(TRACK_HALF_LENGTH, DOWNTOWN_HALF_LENGTH);
  return buildings.find((b) => getFillerBuildingId(b) === buildingId) || null;
}

export async function GET(request: NextRequest) {
  try {
    const buildingId = request.nextUrl.searchParams.get('buildingId') || undefined;
    const images = await listBuildingImages(buildingId);
    return NextResponse.json({ images });
  } catch (error) {
    console.error('City images list error:', error);
    return NextResponse.json({ images: [] });
  }
}

export async function POST(request: NextRequest) {
  try {
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
    const { blocked } = rateLimit('city-image-place', ip, 15, 10 * 60_000);
    if (blocked) {
      return NextResponse.json({ error: 'Too many placements, try again later' }, { status: 429 });
    }

    const body = await request.json();
    const { buildingId, face, u, v, width, height, imageUrl, sessionId } = body;

    if (typeof buildingId !== 'string' || !buildingId) {
      return NextResponse.json({ error: 'Invalid buildingId' }, { status: 400 });
    }
    const building = findFillerBuildingById(buildingId);
    if (!building) {
      return NextResponse.json({ error: 'Unknown building' }, { status: 400 });
    }
    if (typeof face !== 'number' || !isFillerUploadEligibleFace(face)) {
      return NextResponse.json({ error: 'That face is not open for uploads' }, { status: 400 });
    }
    if (![u, v, width, height].every((n) => typeof n === 'number' && Number.isFinite(n))) {
      return NextResponse.json({ error: 'Invalid placement geometry' }, { status: 400 });
    }
    if (u < 0 || u >= 1 || v < 0 || v >= 1 || width <= 0 || height <= 0) {
      return NextResponse.json({ error: 'Placement out of bounds' }, { status: 400 });
    }
    if (u + width > 1.001 || v + height > 1.001) {
      return NextResponse.json({ error: 'Placement extends outside face bounds' }, { status: 400 });
    }

    if (width > FILLER_MAX_IMAGE_FRACTION + 0.001 || height > FILLER_MAX_IMAGE_FRACTION + 0.001) {
      return NextResponse.json({ error: 'Image exceeds the max size for this wall' }, { status: 400 });
    }

    if (typeof imageUrl !== 'string' || !isValidBlobUrl(imageUrl)) {
      return NextResponse.json({ error: 'Invalid imageUrl' }, { status: 400 });
    }

    // Overlap rule: allowed only once this wall is >= 2/3 covered.
    const existing = await listBuildingImagesForFace(buildingId, face);
    const coveredArea = existing.reduce((sum, img) => sum + img.width * img.height, 0);
    if (coveredArea < OVERLAP_FREE_THRESHOLD) {
      const overlapsExisting = existing.some((img) => rectsOverlap({ u, v, width, height }, img));
      if (overlapsExisting) {
        return NextResponse.json({ error: 'That spot overlaps an existing image - this wall needs to be more full before overlapping is allowed' }, { status: 409 });
      }
    }

    const safeSessionId = typeof sessionId === 'string' ? sessionId.slice(0, 128) : '';
    if (safeSessionId) {
      const recentCount = await countRecentPlacementsBySession(safeSessionId, 60 * 60_000);
      if (recentCount >= 20) {
        return NextResponse.json({ error: 'Too many placements this hour' }, { status: 429 });
      }
    }

    const row = await insertBuildingImage({
      buildingId,
      face,
      u,
      v,
      width,
      height,
      imageUrl,
      sessionId: safeSessionId || undefined,
    });

    if (!row) {
      return NextResponse.json({ error: 'Failed to save placement' }, { status: 500 });
    }
    return NextResponse.json({ image: row });
  } catch (error) {
    console.error('City image placement error:', error);
    return NextResponse.json({ error: 'Failed to save placement' }, { status: 500 });
  }
}
