import { Construct } from "constructs";
import * as path from "path";
import { Duration } from "aws-cdk-lib";
import { TableV2 } from "aws-cdk-lib/aws-dynamodb";
import { Architecture, Runtime } from "aws-cdk-lib/aws-lambda";
import { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import { WebSocketApi, WebSocketStage } from "aws-cdk-lib/aws-apigatewayv2";
import { WebSocketLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";

const LAMBDA_DIR = path.join(__dirname, "..", "lambda");

export interface PresenceStandbyConstructProps {
  stageName: string;
  /**
   * Concrete (already-deployed) table name of the primary region's presence
   * table - Global Table replicas keep the exact same name across regions,
   * only the region in the ARN differs. Passed as a plain string rather than
   * a live cross-stack CDK reference because this stack deploys to a
   * different region than the one that owns the TableV2 definition
   * (presence-construct.ts) - CDK can't resolve cross-region tokens across
   * two independently-deployed stacks, so the value has to be captured from
   * the primary stack's output and threaded in here manually. See
   * infra/README.md's multi-region section for the deploy order this implies.
   */
  presenceTableName: string;
}

/**
 * Standby-region twin of PresenceConstruct's compute (Lambda + WebSocket
 * API) - deployed to a second AWS region so THE STREET's live presence
 * layer survives a primary-region outage, not just a traffic spike. Reads
 * and writes the SAME logical DynamoDB Global Table as the primary region
 * (see presence-construct.ts's `replicas` config) via this region's local
 * replica, so no data-plane duplication is needed here - only compute.
 *
 * Deliberately does NOT duplicate BudgetConstruct/AlarmsConstruct - those
 * stay account-wide, not per-region, to avoid double-counting or double-
 * emailing. This construct also does not yet get a custom domain/ACM cert;
 * that's wired in once the Route53 subdomain delegation (a manual step in
 * Cloudflare) is confirmed live - until then, this region is reachable only
 * via its raw execute-api URL, which is fine for standing it up and smoke-
 * testing but not yet part of the wss:// failover hostname the client uses.
 */
export class PresenceStandbyConstruct extends Construct {
  public readonly webSocketApi: WebSocketApi;
  public readonly stage: WebSocketStage;

  constructor(scope: Construct, id: string, props: PresenceStandbyConstructProps) {
    super(scope, id);

    const table = TableV2.fromTableName(this, "PresenceTableReplica", props.presenceTableName);

    const sharedFunctionProps = {
      runtime: Runtime.NODEJS_24_X,
      architecture: Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(10),
      bundling: { minify: true, sourceMap: true },
      environment: {
        PRESENCE_TABLE_NAME: table.tableName,
      },
    };

    const connectFn = new NodejsFunction(this, "ConnectFn", { ...sharedFunctionProps, entry: path.join(LAMBDA_DIR, "connect.ts") });
    const moveFn = new NodejsFunction(this, "MoveFn", { ...sharedFunctionProps, entry: path.join(LAMBDA_DIR, "move.ts") });
    const disconnectFn = new NodejsFunction(this, "DisconnectFn", { ...sharedFunctionProps, entry: path.join(LAMBDA_DIR, "disconnect.ts") });

    for (const fn of [connectFn, moveFn, disconnectFn]) {
      table.grantReadWriteData(fn);
      table.grant(fn, "dynamodb:TransactWriteItems");
    }

    this.webSocketApi = new WebSocketApi(this, "Api", {
      apiName: "the-street-presence-standby",
      routeSelectionExpression: "$request.body.type",
      connectRouteOptions: { integration: new WebSocketLambdaIntegration("ConnectIntegration", connectFn) },
      disconnectRouteOptions: { integration: new WebSocketLambdaIntegration("DisconnectIntegration", disconnectFn) },
    });
    this.webSocketApi.addRoute("move", { integration: new WebSocketLambdaIntegration("MoveIntegration", moveFn) });

    this.stage = new WebSocketStage(this, "Stage", {
      webSocketApi: this.webSocketApi,
      stageName: props.stageName,
      autoDeploy: true,
      // Same abuse-ceiling reasoning as the primary region's stage - see
      // presence-construct.ts. Standby traffic should be near-zero under
      // normal operation (Route53 only sends it live traffic during a
      // primary-region failover), so this is purely a runaway-cost backstop.
      throttle: { rateLimit: 500, burstLimit: 1000 },
    });

    for (const fn of [connectFn, moveFn, disconnectFn]) {
      this.stage.grantManagementApiAccess(fn);
      fn.addEnvironment("WEBSOCKET_CALLBACK_URL", this.stage.callbackUrl);
    }
  }
}
