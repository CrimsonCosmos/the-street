import { Construct } from "constructs";
import { Duration } from "aws-cdk-lib";
import { OpenIdConnectProvider, Role, FederatedPrincipal } from "aws-cdk-lib/aws-iam";
import type { TableV2 } from "aws-cdk-lib/aws-dynamodb";
import type { Bucket } from "aws-cdk-lib/aws-s3";
import type { WebSocketStage } from "aws-cdk-lib/aws-apigatewayv2";

export interface VercelAccessConstructProps {
  /** From your Vercel team URL, e.g. vercel.com/<this> - see /docs/oidc/aws. */
  vercelTeamSlug: string;
  vercelProjectName: string;
  /** Environments allowed to assume this role - keep "development" out unless you deliberately want local dev hitting real AWS. */
  vercelEnvironments: string[];
  objectsTable: TableV2;
  objectsBucket: Bucket;
  /** Read-only - the Next.js route needs to find which connections are near the plaza to broadcast placements to, nothing more. */
  presenceTable: TableV2;
  presenceStage: WebSocketStage;
}

/**
 * Lets the Next.js API routes (running on Vercel, not Lambda) reach AWS
 * directly - short-lived credentials via OIDC federation
 * (AssumeRoleWithWebIdentity), no access keys sitting in Vercel env vars to
 * rotate or leak. See https://vercel.com/docs/oidc/aws.
 *
 * Only the upload/placement HTTP routes need this (S3 + the objects table +
 * broadcasting placements over the WebSocket) - presence/movement itself is
 * handled entirely by the Lambda handlers in presence-construct.ts, which
 * get their AWS access from their own execution role, not this one.
 */
export class VercelAccessConstruct extends Construct {
  public readonly role: Role;

  constructor(scope: Construct, id: string, props: VercelAccessConstructProps) {
    super(scope, id);

    const issuer = `oidc.vercel.com/${props.vercelTeamSlug}`;
    const provider = new OpenIdConnectProvider(this, "VercelOidcProvider", {
      url: `https://${issuer}`,
      clientIds: ["sts.amazonaws.com"],
    });

    const subs = props.vercelEnvironments.map(
      (env) => `owner:${props.vercelTeamSlug}:project:${props.vercelProjectName}:environment:${env}`
    );

    this.role = new Role(this, "VercelRole", {
      roleName: "wintern-street-vercel-access",
      maxSessionDuration: Duration.hours(1),
      assumedBy: new FederatedPrincipal(
        provider.openIdConnectProviderArn,
        {
          StringEquals: { [`${issuer}:aud`]: "sts.amazonaws.com" },
          StringLike: { [`${issuer}:sub`]: subs },
        },
        "sts:AssumeRoleWithWebIdentity"
      ),
    });

    // grantReadWriteData covers everything the objects store actually does:
    // lib/streetPresence/objectsStore.ts is built entirely on conditional
    // single-item writes (ConditionExpression + server-side atomic
    // increments), deliberately not transactions - so unlike the presence
    // Lambdas, this role needs no TransactWriteItems grant.
    props.objectsTable.grantReadWriteData(this.role);

    // PutObject for new uploads, DeleteObject to clean up a replaced
    // podium's old file, GetObject for the post-upload magic-byte check
    // (presigned POST can't inspect file content, only metadata).
    props.objectsBucket.grantReadWrite(this.role);

    props.presenceTable.grantReadData(this.role); // read-only: broadcast lookup only, never writes presence state

    props.presenceStage.grantManagementApiAccess(this.role);
  }
}
