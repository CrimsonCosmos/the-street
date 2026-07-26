import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb, requiredEnv } from "./db";
import { corridorIdsInRange, corridorPartitionKey, sortKeyRangeForQuery, NOTIFY_RADIUS } from "../../../lib/streetPresence/corridor";
import type { RiderItem } from "./types";

/**
 * Every rider within NOTIFY_RADIUS of z, across however many corridors that
 * window actually spans (see corridorIdsInRange - not assumed to be a fixed
 * count). One Query per corridor; DynamoDB Query only accepts a single
 * partition key, so a window spanning multiple corridors can't be done in
 * one call.
 */
export async function queryNearbyRiders(z: number, excludeConnectionId: string): Promise<RiderItem[]> {
  const tableName = requiredEnv("PRESENCE_TABLE_NAME");
  const corridorIds = corridorIdsInRange(z - NOTIFY_RADIUS, z + NOTIFY_RADIUS);
  const { low, high } = sortKeyRangeForQuery(z - NOTIFY_RADIUS, z + NOTIFY_RADIUS);
  const nowEpochSeconds = Math.floor(Date.now() / 1000);

  const results = await Promise.all(
    corridorIds.map((id) =>
      ddb.send(
        new QueryCommand({
          TableName: tableName,
          KeyConditionExpression: "pk = :pk AND sk BETWEEN :low AND :high",
          // DynamoDB's TTL sweeper is lazy (AWS: expired items are "typically
          // deleted within a few days"), and a Query happily returns items
          // whose ttl has already passed. Without this filter a hard-dropped
          // connection lingers in snapshots and broadcast target lists as a
          // frozen ghost until the sweeper reaches it - the TTL is only a
          // real backstop if reads treat expiry as deletion.
          FilterExpression: "#ttl > :now",
          ExpressionAttributeNames: { "#ttl": "ttl" },
          ExpressionAttributeValues: {
            ":pk": corridorPartitionKey(id),
            ":low": low,
            ":high": high,
            ":now": nowEpochSeconds,
          },
        })
      )
    )
  );

  const riders = results.flatMap((r) => (r.Items ?? []) as RiderItem[]);
  return riders.filter((r) => r.connectionId !== excludeConnectionId);
}
