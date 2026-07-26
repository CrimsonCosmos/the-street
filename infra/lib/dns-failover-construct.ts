import { Construct } from "constructs";
import { Duration, CfnOutput } from "aws-cdk-lib";
import { PublicHostedZone, HealthCheck, HealthCheckType, CnameRecord, Failover } from "aws-cdk-lib/aws-route53";

export interface DnsFailoverConstructProps {
  /** Subdomain to create as its own delegated Route53 zone, e.g. "aws.ramandu.com" - NOT the apex domain, so Cloudflare keeps owning everything else untouched. */
  zoneName: string;
  /** Client-facing failover hostname, relative to zoneName - e.g. "street-ws" -> street-ws.aws.ramandu.com. */
  wsRecordName: string;
  primaryRegionWsDomain: string;
  primaryStageName: string;
  secondaryRegionWsDomain: string;
  secondaryStageName: string;
}

/**
 * Route53 active-passive failover for THE STREET's WebSocket endpoint - see
 * infra/README.md's multi-region section for the full picture.
 *
 * IMPORTANT - two-phase activation, not fully live yet:
 * 1) This construct creates the hosted zone + health checks + CNAME failover
 *    records right now. The CNAME records deploy successfully, but resolve
 *    to bare execute-api.*.amazonaws.com hostnames, which do NOT have a TLS
 *    certificate matching this zone's custom hostname - so wss:// connections
 *    to street-ws.<zoneName> will fail certificate validation until step 2.
 * 2) Once the zone is delegated (see the NS records this construct outputs -
 *    they need adding as NS records in Cloudflare, a manual step outside CDK
 *    and outside this AWS account's reach), add an ACM certificate
 *    (DNS-validated via this same hosted zone) and an API Gateway custom
 *    domain mapping in EACH region, then swap these CNAME records for alias
 *    records pointing at the custom domains. Until then, the client should
 *    keep using the primary region's raw execute-api URL directly (see
 *    NEXT_PUBLIC_STREET_WS_URL) - this zone is provisioned and ready, not yet
 *    load-bearing.
 *
 * Why CNAME to a bare domain instead of an alias record: API Gateway
 * WebSocket APIs without a custom domain don't have a Route53-aliasable
 * target - only custom domain names (Regional API Gateway domain + zone ID)
 * can be used with an ALIAS record. A plain CNAME to the execute-api
 * hostname is a valid intermediate step that resolves and fails over
 * correctly at the DNS level today, and becomes swappable for an alias once
 * the custom domain exists in step 2.
 */
export class DnsFailoverConstruct extends Construct {
  public readonly zone: PublicHostedZone;

  constructor(scope: Construct, id: string, props: DnsFailoverConstructProps) {
    super(scope, id);

    this.zone = new PublicHostedZone(this, "Zone", { zoneName: props.zoneName });

    const primaryHealthCheck = new HealthCheck(this, "PrimaryHealthCheck", {
      type: HealthCheckType.HTTPS_STR_MATCH,
      fqdn: props.primaryRegionWsDomain,
      port: 443,
      // WebSocket APIs have no GET route at the stage root, so a healthy
      // region answers with API Gateway's own 403 "Forbidden" JSON body -
      // that response, not a 2xx, IS the "alive and routing correctly"
      // signal here. A dead/unreachable region times out or errors instead.
      resourcePath: `/${props.primaryStageName}`,
      searchString: "Forbidden",
      requestInterval: Duration.seconds(30),
      failureThreshold: 3,
    });

    const secondaryHealthCheck = new HealthCheck(this, "SecondaryHealthCheck", {
      type: HealthCheckType.HTTPS_STR_MATCH,
      fqdn: props.secondaryRegionWsDomain,
      port: 443,
      resourcePath: `/${props.secondaryStageName}`,
      searchString: "Forbidden",
      requestInterval: Duration.seconds(30),
      failureThreshold: 3,
    });

    new CnameRecord(this, "PrimaryWsRecord", {
      zone: this.zone,
      recordName: props.wsRecordName,
      domainName: props.primaryRegionWsDomain,
      ttl: Duration.seconds(30), // short TTL so a failover actually propagates quickly to already-connected clients' reconnect attempts
      failover: Failover.PRIMARY,
      healthCheck: primaryHealthCheck,
      setIdentifier: "primary",
    });

    new CnameRecord(this, "SecondaryWsRecord", {
      zone: this.zone,
      recordName: props.wsRecordName,
      domainName: props.secondaryRegionWsDomain,
      ttl: Duration.seconds(30),
      failover: Failover.SECONDARY,
      healthCheck: secondaryHealthCheck,
      setIdentifier: "secondary",
    });

    new CfnOutput(this, "HostedZoneNameServersOutput", {
      value: this.zone.hostedZoneNameServers ? this.zone.hostedZoneNameServers.join(",") : "unavailable",
      description: `Add these as NS records for ${props.zoneName} in Cloudflare to delegate this subdomain - see DnsFailoverConstruct's header comment for what unlocks once this is done`,
    });
  }
}
