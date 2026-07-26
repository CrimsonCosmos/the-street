import { ApiGatewayManagementApiClient, PostToConnectionCommand, GoneException } from "@aws-sdk/client-apigatewaymanagementapi";
import { ddb, requiredEnv } from "./db";
import { DeleteCommand } from "@aws-sdk/lib-dynamodb";
import { corridorPartitionKey } from "../../../lib/streetPresence/corridor";

let cachedClient: ApiGatewayManagementApiClient | undefined;

/** Reused across warm invocations - the callback URL (from WebSocketStage.callbackUrl, set as an env var by the CDK stack) is stable for the stage's lifetime. */
export function managementApiClient(): ApiGatewayManagementApiClient {
  if (!cachedClient) {
    cachedClient = new ApiGatewayManagementApiClient({ endpoint: requiredEnv("WEBSOCKET_CALLBACK_URL") });
  }
  return cachedClient;
}

/**
 * Sends a message to one connection, treating a stale/closed connection
 * (410 Gone) as expected rather than an error - the corresponding
 * $disconnect event may not have fired yet (best-effort, per AWS docs), so
 * broadcasts are the first place a dead connection tends to surface. Cleans
 * up the stale presence item inline so it doesn't linger until its TTL.
 */
export async function postToConnectionSafe(
  connectionId: string,
  corridorId: number,
  riderSortKeyForConnection: string | undefined,
  data: unknown
): Promise<void> {
  try {
    await managementApiClient().send(
      new PostToConnectionCommand({
        ConnectionId: connectionId,
        Data: Buffer.from(JSON.stringify(data)),
      })
    );
  } catch (err) {
    if (err instanceof GoneException && riderSortKeyForConnection) {
      const tableName = requiredEnv("PRESENCE_TABLE_NAME");
      await ddb
        .send(
          new DeleteCommand({
            TableName: tableName,
            Key: { pk: corridorPartitionKey(corridorId), sk: riderSortKeyForConnection },
          })
        )
        .catch(() => {
          // Best-effort cleanup - the TTL backstop will remove it either way.
        });
      return;
    }
    throw err;
  }
}
