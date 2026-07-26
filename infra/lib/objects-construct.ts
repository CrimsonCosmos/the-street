import { Construct } from "constructs";
import { RemovalPolicy } from "aws-cdk-lib";
import { AttributeType, Billing, ProjectionType, TableV2 } from "aws-cdk-lib/aws-dynamodb";
import { Bucket, BlockPublicAccess, HttpMethods, IBucket } from "aws-cdk-lib/aws-s3";
import { Distribution, CachePolicy, ViewerProtocolPolicy } from "aws-cdk-lib/aws-cloudfront";
import { S3BucketOrigin } from "aws-cdk-lib/aws-cloudfront-origins";

export interface ObjectsConstructProps {
  /** Origins allowed to POST directly to the bucket via presigned uploads - the site's real domains plus localhost for dev. */
  allowedUploadOrigins: string[];
  /** Secondary region(s) this table replicates to as a DynamoDB Global Table. Empty by default (single-region). */
  replicaRegions?: string[];
  /**
   * Concrete (already-deployed) bucket name of a same-account bucket in
   * another region to replicate uploaded objects to for durability - S3
   * bucket ARNs don't encode region, so this works as a plain cross-region
   * reference without needing a live CDK cross-stack token. This is
   * durability only (the objects survive a regional loss), NOT live
   * origin failover - CloudFront still only reads from the primary bucket.
   * True origin-group failover was scoped out: it needs the CloudFront
   * distribution's OAC bucket policy applied to the SECONDARY bucket too,
   * which requires a circular multi-deploy dance (secondary bucket's policy
   * needs this distribution's ID, but this distribution needs the secondary
   * bucket to exist first) that isn't worth it for replaceable, visitor-
   * uploaded decorative assets.
   */
  replicationDestinationBucketName?: string;
}

/**
 * The plaza's uploaded .glb objects - one podium per unique IP (see
 * app/api/street-objects/route.ts on the Next.js side, which owns the
 * upload/replace/daily-cap logic and talks to this table + bucket directly
 * via Vercel OIDC federation, not through a separate API Gateway REST layer).
 * S3 was chosen over keeping this on Vercel Blob specifically because
 * S3->CloudFront transfer is free and object keys are content-addressed
 * (UUIDs), which makes near-perfect cache hit ratios trivial - see the
 * earlier system-design discussion about bandwidth scaling with visitor
 * count x object count.
 */
export class ObjectsConstruct extends Construct {
  public readonly table: TableV2;
  public readonly bucket: Bucket;
  public readonly distribution: Distribution;

  static readonly ALL_OBJECTS_INDEX = "AllObjectsIndex";

  constructor(scope: Construct, id: string, props: ObjectsConstructProps) {
    super(scope, id);

    // Holds real, uploader-attributable content references - unlike the
    // presence table, this is worth protecting from accidental deletion.
    this.table = new TableV2(this, "ObjectsTable", {
      partitionKey: { name: "pk", type: AttributeType.STRING }, // OBJECT#<ipHash>
      sortKey: { name: "sk", type: AttributeType.STRING }, // META
      billing: Billing.onDemand(),
      removalPolicy: RemovalPolicy.RETAIN,
      // Unlike presence, this table holds real uploader-attributable data -
      // replicating it means a regional failover doesn't also mean losing
      // read access to who's uploaded what. The daily-cap conditional writes
      // (objectsStore.ts) stay correct under Global Tables' last-writer-wins
      // because uploads are already rare/low-contention per IP, not a hot key.
      replicas: props.replicaRegions?.map((region) => ({ region })),
    });

    // Total object count is bounded by unique uploaders (one podium each),
    // not by traffic - realistically low thousands even at scale, so a GSI
    // scan-free listing query is cheap and simple rather than needing
    // pagination machinery.
    this.table.addGlobalSecondaryIndex({
      indexName: ObjectsConstruct.ALL_OBJECTS_INDEX,
      partitionKey: { name: "gsiPk", type: AttributeType.STRING }, // constant "ALL_OBJECTS"
      sortKey: { name: "podiumSlot", type: AttributeType.NUMBER },
      projectionType: ProjectionType.ALL,
    });

    const replicationDestination: IBucket | undefined = props.replicationDestinationBucketName
      ? Bucket.fromBucketName(this, "ReplicationDestinationBucket", props.replicationDestinationBucketName)
      : undefined;

    this.bucket = new Bucket(this, "ObjectsBucket", {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      removalPolicy: RemovalPolicy.RETAIN,
      // CRR requires versioning on both source and destination buckets.
      versioned: true,
      cors: [
        {
          allowedMethods: [HttpMethods.POST, HttpMethods.PUT],
          allowedOrigins: props.allowedUploadOrigins,
          allowedHeaders: ["*"],
          maxAge: 3000,
        },
      ],
      replicationRules: replicationDestination ? [{ destination: replicationDestination, deleteMarkerReplication: true }] : undefined,
    });

    // Origin Access Control, not the legacy Origin Access Identity - the
    // bucket stays fully private, only this distribution can read from it.
    this.distribution = new Distribution(this, "ObjectsDistribution", {
      defaultBehavior: {
        origin: S3BucketOrigin.withOriginAccessControl(this.bucket),
        viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: CachePolicy.CACHING_OPTIMIZED,
      },
      comment: "THE STREET - plaza .glb objects",
    });
  }
}
