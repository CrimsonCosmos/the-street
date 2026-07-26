import { NextRequest, NextResponse } from 'next/server';
import {
  trackPageView,
  trackEngagement,
  trackClick,
  trackEvent,
  trackHumannessSignals,
} from '@/lib/analytics-turso';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { type, ...data } = body;

    switch (type) {
      case 'pageview':
        const result = await trackPageView({
          path: data.path,
          referrer: data.referrer,
          sessionId: data.sessionId,
          screenWidth: data.screenWidth,
          screenHeight: data.screenHeight,
          viewportWidth: data.viewportWidth,
          viewportHeight: data.viewportHeight,
          pixelRatio: data.pixelRatio,
          connectionType: data.connectionType,
          effectiveType: data.effectiveType,
          pageLoadTime: data.pageLoadTime,
          domReadyTime: data.domReadyTime,
          language: data.language,
          languages: data.languages,
          darkMode: data.darkMode,
          timezone: data.timezone,
          isReturnVisit: data.isReturnVisit,
          utmSource: data.utmSource,
          utmMedium: data.utmMedium,
          utmCampaign: data.utmCampaign,
          utmTerm: data.utmTerm,
          utmContent: data.utmContent,
        });
        return NextResponse.json({ success: true, pageViewId: result?.pageViewId });

      case 'engagement':
        await trackEngagement({
          pageViewId: data.pageViewId,
          sessionId: data.sessionId,
          path: data.path,
          timeOnPage: data.timeOnPage,
          engagedTime: data.engagedTime,
          maxScrollDepth: data.maxScrollDepth,
          scroll25: data.scroll25,
          scroll50: data.scroll50,
          scroll75: data.scroll75,
          scroll100: data.scroll100,
        });
        return NextResponse.json({ success: true });

      case 'click':
        await trackClick({
          sessionId: data.sessionId,
          path: data.path,
          elementType: data.elementType,
          elementId: data.elementId,
          elementClass: data.elementClass,
          elementText: data.elementText,
          href: data.href,
          x: data.x,
          y: data.y,
          viewportX: data.viewportX,
          viewportY: data.viewportY,
          isOutbound: data.isOutbound,
          isDownload: data.isDownload,
          isRageClick: data.isRageClick,
          isDeadClick: data.isDeadClick,
        });
        return NextResponse.json({ success: true });

      case 'event':
        await trackEvent({
          name: data.name,
          category: data.category,
          path: data.path,
          data: data.data,
          sessionId: data.sessionId,
        });
        return NextResponse.json({ success: true });

      case 'humanness':
        await trackHumannessSignals({
          sessionId: data.sessionId,
          hasMouseMovement: data.hasMouseMovement,
          hasScroll: data.hasScroll,
          hasClick: data.hasClick,
          hasTouch: data.hasTouch,
          hasKeyboard: data.hasKeyboard,
          webglRenderer: data.webglRenderer,
          isWebglSuspicious: data.isWebglSuspicious,
          navigatorWebdriver: data.navigatorWebdriver,
          pluginCount: data.pluginCount,
          screenConsistency: data.screenConsistency,
          timeToFirstInteraction: data.timeToFirstInteraction,
        });
        return NextResponse.json({ success: true });

      // For other event types, just acknowledge
      default:
        return NextResponse.json({ success: true });
    }
  } catch (error) {
    console.error('Track API error:', error);
    // Return success anyway to not break client
    return NextResponse.json({ success: true });
  }
}

const ALLOWED_ORIGINS = [
  'https://winterns.com',
  'https://www.winterns.com',
  'https://ramandu.com',
  'https://www.ramandu.com',
];

function getCorsOrigin(request: NextRequest): string {
  const origin = request.headers.get('origin') || '';
  return ALLOWED_ORIGINS.includes(origin) ? origin : '';
}

export async function OPTIONS(request: NextRequest) {
  const corsOrigin = getCorsOrigin(request);
  return new NextResponse(null, {
    status: 204,
    headers: {
      ...(corsOrigin && { 'Access-Control-Allow-Origin': corsOrigin }),
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    },
  });
}
