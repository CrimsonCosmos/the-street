import { Construct } from "constructs";
import { Duration } from "aws-cdk-lib";
import { Alarm, ComparisonOperator, Metric, TreatMissingData } from "aws-cdk-lib/aws-cloudwatch";
import { SnsAction } from "aws-cdk-lib/aws-cloudwatch-actions";
import { Topic } from "aws-cdk-lib/aws-sns";
import { EmailSubscription } from "aws-cdk-lib/aws-sns-subscriptions";
import { IFunction } from "aws-cdk-lib/aws-lambda";
import { ITableV2 } from "aws-cdk-lib/aws-dynamodb";
import { WebSocketApi, WebSocketStage } from "aws-cdk-lib/aws-apigatewayv2";

export interface AlarmsConstructProps {
  notificationEmail: string;
  functions: { id: string; fn: IFunction }[];
  tables: { id: string; table: ITableV2 }[];
  webSocketApi: WebSocketApi;
  stage: WebSocketStage;
}

/**
 * Operational alarms, separate from BudgetConstruct's cost-only alerting -
 * the budget tells you if this gets expensive, this tells you if it's
 * actually broken (throttling/erroring) at a point where it's still free,
 * which the budget alarm would never catch on its own.
 */
export class AlarmsConstruct extends Construct {
  constructor(scope: Construct, id: string, props: AlarmsConstructProps) {
    super(scope, id);

    const topic = new Topic(this, "OpsAlarmTopic", { topicName: "the-street-ops-alarms" });
    topic.addSubscription(new EmailSubscription(props.notificationEmail));
    const action = new SnsAction(topic);

    for (const { id, fn } of props.functions) {
      new Alarm(this, `${id}ErrorsAlarm`, {
        metric: fn.metricErrors({ period: Duration.minutes(5), statistic: "Sum" }),
        threshold: 1,
        evaluationPeriods: 1,
        comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: TreatMissingData.NOT_BREACHING,
        alarmDescription: `${id} raised at least one error in a 5 minute window.`,
      }).addAlarmAction(action);

      new Alarm(this, `${id}ThrottlesAlarm`, {
        metric: fn.metricThrottles({ period: Duration.minutes(5), statistic: "Sum" }),
        threshold: 1,
        evaluationPeriods: 1,
        comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: TreatMissingData.NOT_BREACHING,
        alarmDescription: `${id} was throttled - check the account Lambda concurrency quota.`,
      }).addAlarmAction(action);
    }

    for (const { id, table } of props.tables) {
      new Alarm(this, `${id}ThrottledRequestsAlarm`, {
        metric: new Metric({
          namespace: "AWS/DynamoDB",
          metricName: "ThrottledRequests",
          dimensionsMap: { TableName: table.tableName },
          period: Duration.minutes(5),
          statistic: "Sum",
        }),
        threshold: 1,
        evaluationPeriods: 1,
        comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: TreatMissingData.NOT_BREACHING,
        alarmDescription: `${id} throttled requests - on-demand billing should auto-scale past this, so a hit here usually means a hot partition key, not raw volume.`,
      }).addAlarmAction(action);
    }

    new Alarm(this, "WebSocket5xxAlarm", {
      metric: new Metric({
        namespace: "AWS/ApiGateway",
        metricName: "5XXError",
        dimensionsMap: { ApiId: props.webSocketApi.apiId, Stage: props.stage.stageName },
        period: Duration.minutes(5),
        statistic: "Sum",
      }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: TreatMissingData.NOT_BREACHING,
      alarmDescription: "THE STREET WebSocket API returned server errors - check Lambda logs and the account concurrency/throttle quotas first.",
    }).addAlarmAction(action);
  }
}
