import { Construct } from "constructs";
import { Stack, StackProps, CfnOutput, RemovalPolicy } from "aws-cdk-lib";
import { Bucket, BlockPublicAccess } from "aws-cdk-lib/aws-s3";
import { PresenceStandbyConstruct } from "./presence-standby-construct";

export interface StreetStandbyStackProps extends StackProps {
  stageName: string;
  /** Concrete presence table name from the already-deployed primary StreetStack - see presence-standby-construct.ts for why this can't be a live CDK reference. */
  presenceTableName: string;
}

/**
 * The secondary-region half of THE STREET's multi-region setup - see
 * street-stack.ts (primary, us-east-1) for the full architecture. Deploy
 * order matters: StreetStack must be deployed FIRST with replicaRegions
 * including this stack's region, so the Global Table replica this stack
 * imports by name actually exists before this stack tries to grant
 * permissions on it.
 *
 * Deliberately narrow scope: only the pieces that need real regional
 * compute/storage (presence Lambdas+WebSocket API, and a plain S3 bucket as
 * a same-account CRR destination for durability). Everything else - the
 * Vercel OIDC role, the budget, the ops alarms, CloudFront - stays in the
 * primary stack because IAM/Budgets/CloudFront are account-wide or already
 * globally distributed and duplicating them would just double-count.
 */
export class StreetStandbyStack extends Stack {
  public readonly objectsReplicaBucket: Bucket;
  public readonly presence: PresenceStandbyConstruct;

  constructor(scope: Construct, id: string, props: StreetStandbyStackProps) {
    super(scope, id, props);

    this.presence = new PresenceStandbyConstruct(this, "PresenceStandby", {
      stageName: props.stageName,
      presenceTableName: props.presenceTableName,
    });

    // Pure CRR destination, not read directly by anything yet (no origin
    // failover wired up - see objects-construct.ts's replicationRules
    // comment for why). Same RETAIN policy as the primary bucket: this
    // exists specifically so a regional loss of the primary doesn't also
    // mean losing the uploaded .glb files themselves.
    this.objectsReplicaBucket = new Bucket(this, "ObjectsReplicaBucket", {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      removalPolicy: RemovalPolicy.RETAIN,
      versioned: true,
    });

    new CfnOutput(this, "StandbyWebSocketUrlOutput", { value: this.presence.stage.url, description: "Raw standby-region WS URL - not yet the client-facing failover hostname, see infra/README.md" });
    new CfnOutput(this, "StandbyWebSocketDomainOutput", { value: `${this.presence.webSocketApi.apiId}.execute-api.${this.region}.amazonaws.com`, description: "Bare domain, for the Route53 health check target" });
    new CfnOutput(this, "ObjectsReplicaBucketNameOutput", { value: this.objectsReplicaBucket.bucketName, description: "Feed into StreetStack's replicationDestinationBucketName prop" });
  }
}
