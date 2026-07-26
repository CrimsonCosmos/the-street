/**
 * Notifies riders currently near the plaza when an object is placed/replaced
 * - a real-time nice-to-have on top of the existing poll (GET
 * /api/street-objects), not a replacement for it. The poll remains the
 * source of truth a client falls back to if a broadcast is ever missed
 * (same backstop relationship as the presence table's TTL vs. $disconnect).
 *
 * PLAZA_ORIGIN_Z is duplicated from components/TheStreet.tsx rather than
 * imported, matching that file's own existing "keep in sync with
 * party/presence.ts and app/api/city-images/route.ts" convention for
 * TRACK_HALF_LENGTH - not a new pattern introduced here.
 */
import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { PostToConnectionCommand, GoneException } from "@aws-sdk/client-apigatewaymanagementapi";
import { ddb, apiGatewayManagementApi, requiredEnv } from "./awsClients";
import { corridorIdsInRange, corridorPartitionKey, sortKeyRangeForQuery, NOTIFY_RADIUS } from "./corridor";

const TRACK_HALF_LENGTH = 2333;
const PLAZA_Z = TRACK_HALF_LENGTH + 140;

interface RiderItem {
  connectionId: string;
}

export async function broadcastPlazaUpdate(payload: unknown): Promise<void> {
  const presenceTable = requiredEnv("STREET_PRESENCE_TABLE_NAME");
  const corridorIds = corridorIdsInRange(PLAZA_Z - NOTIFY_RADIUS, PLAZA_Z + NOTIFY_RADIUS);
  const { low, high } = sortKeyRangeForQuery(PLAZA_Z - NOTIFY_RADIUS, PLAZA_Z + NOTIFY_RADIUS);
  const nowEpochSeconds = Math.floor(Date.now() / 1000);

  const results = await Promise.all(
    corridorIds.map((id) =>
      ddb().send(
        new QueryCommand({
          TableName: presenceTable,
          KeyConditionExpression: "pk = :pk AND sk BETWEEN :low AND :high",
          // Skip TTL-expired items the lazy sweeper hasn't removed yet -
          // same reasoning as infra/lambda/shared/spatialQuery.ts.
          FilterExpression: "#ttl > :now",
          ExpressionAttributeNames: { "#ttl": "ttl" },
          ExpressionAttributeValues: { ":pk": corridorPartitionKey(id), ":low": low, ":high": high, ":now": nowEpochSeconds },
        })
      )
    )
  );
  const riders = results.flatMap((r) => (r.Items ?? []) as RiderItem[]);

  const client = apiGatewayManagementApi();
  await Promise.all(
    riders.map((r) =>
      client
        .send(new PostToConnectionCommand({ ConnectionId: r.connectionId, Data: Buffer.from(JSON.stringify(payload)) }))
        .catch((err) => {
          if (err instanceof GoneException) return; // stale connection - the presence table's own TTL/broadcast-cleanup handles this, not our job here
          console.error("Failed to broadcast plaza update to connection:", r.connectionId, err);
        })
    )
  );
}
