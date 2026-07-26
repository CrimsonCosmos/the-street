import { Construct } from "constructs";
import * as path from "path";
import { Duration, RemovalPolicy } from "aws-cdk-lib";
import { AttributeType, Billing, TableV2 } from "aws-cdk-lib/aws-dynamodb";
import { Architecture, Runtime } from "aws-cdk-lib/aws-lambda";
import { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import { WebSocketApi, WebSocketStage } from "aws-cdk-lib/aws-apigatewayv2";
import { WebSocketLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import { Alarm, ComparisonOperator, TreatMissingData } from "aws-cdk-lib/aws-cloudwatch";
import { SnsAction } from "aws-cdk-lib/aws-cloudwatch-actions";
import { Topic } from "aws-cdk-lib/aws-sns";
import { EmailSubscription } from "aws-cdk-lib/aws-sns-subscriptions";

const LAMBDA_DIR = path.join(__dirname, "..", "lambda");

export interface PresenceConstructProps {
  /** Stage name for the WebSocket API deployment, e.g. "dev" or "prod". */
  stageName: string;
  /** Email notified when the move Lambda's invocation rate looks like a runaway (bot loop, retry storm). */
  alarmEmail: string;
  /** Secondary region(s) this table replicates to as a DynamoDB Global Table - see infra/README.md's multi-region section. Empty by default (single-region). */
  replicaRegions?: string[];
}

/**
 * THE STREET's live presence backend - replaces the single-room PartyKit
 * server. See infra/lambda/shared/corridor.ts for why this is sharded by
 * corridor instead of one global broadcast room.
 */
export class PresenceConstruct extends Construct {
  public readonly webSocketApi: WebSocketApi;
  public readonly stage: WebSocketStage;
  public readonly table: TableV2;
  public readonly connectFn: NodejsFunction;
  public readonly moveFn: NodejsFunction;
  public readonly disconnectFn: NodejsFunction;

  constructor(scope: Construct, id: string, props: PresenceConstructProps) {
    super(scope, id);

    // Pure ephemeral cache of "who's connected right now" - every item
    // carries a TTL, and losing this table entirely just means everyone's
    // avatar reconnects (no durable data to protect), unlike street-objects.
    this.table = new TableV2(this, "PresenceTable", {
      partitionKey: { name: "pk", type: AttributeType.STRING },
      sortKey: { name: "sk", type: AttributeType.STRING },
      timeToLiveAttribute: "ttl",
      billing: Billing.onDemand(),
      removalPolicy: RemovalPolicy.DESTROY,
      // Global Table replicas - each region's Lambdas read/write the same
      // logical table via a region-local replica endpoint (just point the
      // SDK client at that region, same table name). TTL deletes and writes
      // propagate to every replica automatically; since every item here is
      // already ephemeral (TTL-backed), there's no conflict-resolution
      // story to worry about beyond DynamoDB's built-in last-writer-wins.
      replicas: props.replicaRegions?.map((region) => ({ region })),
    });

    const sharedFunctionProps = {
      runtime: Runtime.NODEJS_24_X,
      architecture: Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(10),
      bundling: { minify: true, sourceMap: true },
      environment: {
        PRESENCE_TABLE_NAME: this.table.tableName,
      },
    };

    const connectFn = (this.connectFn = new NodejsFunction(this, "ConnectFn", {
      ...sharedFunctionProps,
      entry: path.join(LAMBDA_DIR, "connect.ts"),
    }));
    const moveFn = (this.moveFn = new NodejsFunction(this, "MoveFn", {
      ...sharedFunctionProps,
      entry: path.join(LAMBDA_DIR, "move.ts"),
    }));
    const disconnectFn = (this.disconnectFn = new NodejsFunction(this, "DisconnectFn", {
      ...sharedFunctionProps,
      entry: path.join(LAMBDA_DIR, "disconnect.ts"),
    }));

    // grantReadWriteData covers Get/Put/Update/Delete/Query/Scan/BatchWrite
    // but NOT TransactWriteItems - every handler here uses transactions (see
    // infra/lambda/move.ts's write-before-delete correctness fix), so that
    // needs a separate, explicitly-scoped grant on top.
    for (const fn of [connectFn, moveFn, disconnectFn]) {
      this.table.grantReadWriteData(fn);
      this.table.grant(fn, "dynamodb:TransactWriteItems");
    }

    this.webSocketApi = new WebSocketApi(this, "Api", {
      apiName: "the-street-presence",
      // Matches the wire format already used by both directions of
      // party/presence.ts's protocol ({type: "move", ...} etc.) instead of
      // API Gateway's default $request.body.action - one message shape
      // everywhere (client->server and server->client) rather than two.
      routeSelectionExpression: "$request.body.type",
      connectRouteOptions: { integration: new WebSocketLambdaIntegration("ConnectIntegration", connectFn) },
      disconnectRouteOptions: { integration: new WebSocketLambdaIntegration("DisconnectIntegration", disconnectFn) },
    });
    this.webSocketApi.addRoute("move", {
      integration: new WebSocketLambdaIntegration("MoveIntegration", moveFn),
    });

    this.stage = new WebSocketStage(this, "Stage", {
      webSocketApi: this.webSocketApi,
      stageName: props.stageName,
      autoDeploy: true,
      // Abuse ceiling, not a capacity plan: the WebSocket has no auth, so
      // without a throttle a bot loop meters the bill directly (every
      // message = Lambda + DynamoDB transaction + fan-out). 500 msg/s
      // sustained is ~75 riders all moving at the client's full 150ms send
      // rate - far beyond organic traffic - while capping a runaway at
      // roughly 1/40th of what an unthrottled flood could spend. NOTE:
      // stage throttles are aggregate, not per-connection - legit visitors
      // share this pool with any attacker, so if the site ever actually
      // grows past ~50 concurrent movers, raise this deliberately.
      throttle: { rateLimit: 500, burstLimit: 1000 },
    });

    // Complements the other two alerting layers rather than duplicating
    // them: the cost budget (budget-construct.ts) emails on spend data that
    // lags ~a day, and AlarmsConstruct fires on "it's broken" signals
    // (errors/throttles/5xx) - but a runaway of perfectly *successful*
    // invocations (bot loop pumping valid moves under the stage throttle)
    // trips neither. This fires within minutes on exactly that: 60k
    // invocations/5min is ~200 moves/sec sustained, several times any
    // plausible organic load. Notification-only, matching the budget's
    // "don't crash, just tell me" philosophy.
    const alertTopic = new Topic(this, "PresenceAlerts");
    alertTopic.addSubscription(new EmailSubscription(props.alarmEmail));
    const moveInvocationAlarm = new Alarm(this, "MoveInvocationRateAlarm", {
      alarmDescription: "THE STREET presence: move Lambda invocation rate looks like a runaway (bot loop / retry storm)",
      metric: moveFn.metricInvocations({ period: Duration.minutes(5) }),
      threshold: 60000,
      evaluationPeriods: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: TreatMissingData.NOT_BREACHING,
    });
    moveInvocationAlarm.addAlarmAction(new SnsAction(alertTopic));

    // Lets connect/move/disconnect push messages back out to other
    // connections (ApiGatewayManagementApi's PostToConnection) - scoped to
    // this exact API/stage, not a wildcard.
    for (const fn of [connectFn, moveFn, disconnectFn]) {
      this.stage.grantManagementApiAccess(fn);
      fn.addEnvironment("WEBSOCKET_CALLBACK_URL", this.stage.callbackUrl);
    }
  }
}
