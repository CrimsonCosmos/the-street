import { Construct } from "constructs";
import { Duration } from "aws-cdk-lib";
import { Distribution, CachePolicy, CacheQueryStringBehavior, CacheHeaderBehavior, ViewerProtocolPolicy, OriginProtocolPolicy } from "aws-cdk-lib/aws-cloudfront";
import { HttpOrigin } from "aws-cdk-lib/aws-cloudfront-origins";

export interface EmbedCacheConstructProps {
  /** The Vercel deployment's origin domain, e.g. "www.ramandu.com" - not changed by this construct, just read from. */
  vercelOriginDomain: string;
}

/**
 * Caching layer in front of the ~30 building-embed routes
 * (components/TheStreet.tsx's embedSrc()) - NOT a migration off Vercel. The
 * pages themselves are untouched; this only absorbs repeat/concurrent reads
 * at the edge so a traffic spike on THE STREET (each visitor mounts up to
 * MAX_MOUNTED_EMBEDS iframes - see TheStreet.tsx for the current cap)
 * doesn't multiply Vercel's origin bandwidth bill by visitor count. See the
 * earlier "static export carries real per-route compatibility risk"
 * discussion for why this is a cache layer and not a rehost.
 *
 * Uses CloudFront's own *.cloudfront.net domain rather than a custom
 * ramandu.com subdomain - a custom alias would need an ACM certificate
 * DNS-validated through Cloudflare (this repo's actual DNS provider, not
 * Route53), which is a manual cross-service step outside what CDK alone can
 * do.
 *
 * Two things to verify BEFORE pointing embedSrc() at this distribution:
 * 1) The hit rate may be ~zero as configured. The cache policy's defaultTtl
 *    only applies when the origin sends no Cache-Control header at all, and
 *    Vercel always sends one (force-dynamic routes send no-store, which
 *    minTtl=0 honors). Check the distribution's CacheHitRate metric under
 *    real traffic before trusting this layer to absorb anything.
 * 2) Serving embeds from *.cloudfront.net makes them cross-origin to the
 *    street page, which silently breaks the frame-rate LOD protocol: both
 *    sides target and filter postMessage with window.location.origin (see
 *    lib/streetLod.ts and TheStreet.tsx's sendTier/onLodReady), so every
 *    tier message would be dropped and embeds would free-run. Cross-origin
 *    iframes also lose the shared-renderer-thread assumption that motivated
 *    the LOD governor in the first place. Reconcile the LOD protocol with
 *    the new origin before flipping.
 */
export class EmbedCacheConstruct extends Construct {
  public readonly distribution: Distribution;

  constructor(scope: Construct, id: string, props: EmbedCacheConstructProps) {
    super(scope, id);

    const cachePolicy = new CachePolicy(this, "EmbedCachePolicy", {
      comment: "THE STREET building embeds - cache aggressively, content is identical per visitor",
      // Query strings matter here (embedSrc() appends ?embed=street, and
      // real page params can follow) - cache on the exact same key Vercel
      // would see, not a guess at which params are safe to ignore.
      queryStringBehavior: CacheQueryStringBehavior.all(),
      headerBehavior: CacheHeaderBehavior.none(),
      defaultTtl: Duration.minutes(5),
      minTtl: Duration.seconds(0), // still honors an explicit no-store/no-cache from a specific route if one ever needs it
      maxTtl: Duration.hours(1),
      enableAcceptEncodingBrotli: true,
      enableAcceptEncodingGzip: true,
    });

    this.distribution = new Distribution(this, "EmbedDistribution", {
      comment: "THE STREET - building embed cache (in front of Vercel, not a rehost)",
      defaultBehavior: {
        origin: new HttpOrigin(props.vercelOriginDomain, {
          protocolPolicy: OriginProtocolPolicy.HTTPS_ONLY,
        }),
        viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy,
      },
    });
  }
}
