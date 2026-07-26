import { Construct } from "constructs";
import { Stack, StackProps, CfnOutput } from "aws-cdk-lib";
import { PresenceConstruct } from "./presence-construct";
import { ObjectsConstruct } from "./objects-construct";
import { EmbedCacheConstruct } from "./embed-cache-construct";
import { VercelAccessConstruct } from "./vercel-access-construct";
import { BudgetConstruct } from "./budget-construct";
import { AlarmsConstruct } from "./alarms-construct";
import { DnsFailoverConstruct } from "./dns-failover-construct";

export interface StreetStackProps extends StackProps {
  stageName: string;
  vercelTeamSlug: string;
  vercelProjectName: string;
  vercelEnvironments: string[];
  vercelOriginDomain: string;
  allowedUploadOrigins: string[];
  budgetNotificationEmail: string;
  budgetMonthlyLimitUsd: number;
  /** Secondary AWS region(s) for DynamoDB Global Table replicas - see infra/README.md's multi-region section. */
  replicaRegions?: string[];
  /** Concrete bucket name (from an already-deployed StreetStandbyStack) to replicate uploaded objects into for durability. */
  replicationDestinationBucketName?: string;
  /** Wires up the Route53 failover zone/health checks/records once the standby stack has been deployed at least once - all four required together. */
  standbyDns?: {
    zoneName: string;
    wsRecordName: string;
    secondaryRegionWsDomain: string;
    secondaryStageName: string;
  };
}

/** Everything THE STREET's dependencies need on AWS - see infra/README.md for the full architecture writeup. */
export class StreetStack extends Stack {
  constructor(scope: Construct, id: string, props: StreetStackProps) {
    super(scope, id, props);

    const presence = new PresenceConstruct(this, "Presence", {
      stageName: props.stageName,
      alarmEmail: props.budgetNotificationEmail,
      replicaRegions: props.replicaRegions,
    });

    const objects = new ObjectsConstruct(this, "Objects", {
      allowedUploadOrigins: props.allowedUploadOrigins,
      replicaRegions: props.replicaRegions,
      replicationDestinationBucketName: props.replicationDestinationBucketName,
    });

    const embedCache = new EmbedCacheConstruct(this, "EmbedCache", {
      vercelOriginDomain: props.vercelOriginDomain,
    });

    const vercelAccess = new VercelAccessConstruct(this, "VercelAccess", {
      vercelTeamSlug: props.vercelTeamSlug,
      vercelProjectName: props.vercelProjectName,
      vercelEnvironments: props.vercelEnvironments,
      objectsTable: objects.table,
      objectsBucket: objects.bucket,
      presenceTable: presence.table,
      presenceStage: presence.stage,
    });

    new BudgetConstruct(this, "Budget", {
      notificationEmail: props.budgetNotificationEmail,
      monthlyLimitUsd: props.budgetMonthlyLimitUsd,
    });

    new AlarmsConstruct(this, "Alarms", {
      notificationEmail: props.budgetNotificationEmail,
      functions: [
        { id: "PresenceConnectFn", fn: presence.connectFn },
        { id: "PresenceMoveFn", fn: presence.moveFn },
        { id: "PresenceDisconnectFn", fn: presence.disconnectFn },
      ],
      tables: [
        { id: "PresenceTable", table: presence.table },
        { id: "ObjectsTable", table: objects.table },
      ],
      webSocketApi: presence.webSocketApi,
      stage: presence.stage,
    });

    if (props.standbyDns) {
      new DnsFailoverConstruct(this, "DnsFailover", {
        zoneName: props.standbyDns.zoneName,
        wsRecordName: props.standbyDns.wsRecordName,
        primaryRegionWsDomain: `${presence.webSocketApi.apiId}.execute-api.${this.region}.amazonaws.com`,
        primaryStageName: props.stageName,
        secondaryRegionWsDomain: props.standbyDns.secondaryRegionWsDomain,
        secondaryStageName: props.standbyDns.secondaryStageName,
      });
    }

    // Everything the Next.js app (app/api/street-objects/*, presence.ts)
    // needs to talk to AWS - each description names the exact Vercel env
    // var this value becomes. Keep NEXT_PUBLIC_STREET_PRESENCE_BACKEND
    // unset (or "partykit") until these are verified under real load - see
    // the dual-run migration plan.
    new CfnOutput(this, "WebSocketUrlOutput", { value: presence.stage.url, description: "Vercel env var: NEXT_PUBLIC_STREET_WS_URL" });
    new CfnOutput(this, "WebSocketCallbackUrlOutput", { value: presence.stage.callbackUrl, description: "Vercel env var: STREET_WEBSOCKET_CALLBACK_URL" });
    new CfnOutput(this, "PresenceTableNameOutput", { value: presence.table.tableName, description: "Vercel env var: STREET_PRESENCE_TABLE_NAME" });
    new CfnOutput(this, "ObjectsTableNameOutput", { value: objects.table.tableName, description: "Vercel env var: STREET_OBJECTS_TABLE_NAME" });
    new CfnOutput(this, "ObjectsBucketNameOutput", { value: objects.bucket.bucketName, description: "Vercel env var: STREET_OBJECTS_BUCKET_NAME" });
    new CfnOutput(this, "ObjectsCdnDomainOutput", { value: objects.distribution.distributionDomainName, description: "Vercel env var: STREET_OBJECTS_CDN_DOMAIN" });
    new CfnOutput(this, "EmbedCacheDistributionDomainOutput", { value: embedCache.distribution.distributionDomainName, description: "Candidate domain for embedSrc() - read EmbedCacheConstruct's header caveats first (cross-origin embeds break the street-lod postMessage protocol, and the hit rate needs verifying)" });
    new CfnOutput(this, "VercelRoleArnOutput", { value: vercelAccess.role.roleArn, description: "Vercel env var: AWS_ROLE_ARN" });
    new CfnOutput(this, "AwsRegionOutput", { value: this.region, description: "Vercel env var: AWS_REGION (pin explicitly, don't rely on Vercel's function-region default)" });
  }
}
