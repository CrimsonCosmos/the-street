import { Construct } from "constructs";
import { CfnBudget } from "aws-cdk-lib/aws-budgets";

export interface BudgetConstructProps {
  notificationEmail: string;
  /** Monthly USD threshold this budget tracks against. Purely a notification trigger, not a spend cap - nothing here throttles or pauses resources. */
  monthlyLimitUsd: number;
}

/**
 * Notification-only cost guardrail for THE STREET's AWS footprint - flagged
 * explicitly in the earlier system-design review as a "regret trap" to close
 * before building anything real: usage-based pricing with no alerting means
 * a bug (recursive Lambda, retry storm) can produce a real bill overnight
 * with nobody noticing until the invoice arrives. This does NOT pause or
 * throttle anything automatically - it only emails, on purpose, matching the
 * "scale to match load, don't crash, just tell me if it gets expensive"
 * requirement from earlier in the project.
 */
export class BudgetConstruct extends Construct {
  constructor(scope: Construct, id: string, props: BudgetConstructProps) {
    super(scope, id);

    const subscriber: CfnBudget.SubscriberProperty = {
      subscriptionType: "EMAIL",
      address: props.notificationEmail,
    };

    new CfnBudget(this, "MonthlyCostBudget", {
      budget: {
        budgetName: "the-street-monthly-cost",
        budgetType: "COST",
        timeUnit: "MONTHLY",
        budgetLimit: { amount: props.monthlyLimitUsd, unit: "USD" },
      },
      notificationsWithSubscribers: [
        {
          // Fires early, before the month closes, based on the current spend trend.
          notification: {
            notificationType: "FORECASTED",
            comparisonOperator: "GREATER_THAN",
            threshold: 80,
            thresholdType: "PERCENTAGE",
          },
          subscribers: [subscriber],
        },
        {
          // Fires on real, already-incurred spend - the trend alert above can miss a sudden spike.
          notification: {
            notificationType: "ACTUAL",
            comparisonOperator: "GREATER_THAN",
            threshold: 100,
            thresholdType: "PERCENTAGE",
          },
          subscribers: [subscriber],
        },
      ],
    });
  }
}
