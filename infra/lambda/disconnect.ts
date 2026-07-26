import type { APIGatewayProxyWebsocketEventV2, APIGatewayProxyWebsocketHandlerV2 } from "aws-lambda";
import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { ddb, requiredEnv } from "./shared/db";
import { corridorPartitionKey, riderSortKey } from "../../lib/streetPresence/corridor";
import type { ConnectionItem } from "./shared/types";
import { queryNearbyRiders } from "./shared/spatialQuery";
import { postToConnectionSafe } from "./shared/broadcast";

// $disconnect is documented by AWS as best-effort - it can fail to fire on
// an ungraceful network drop. That's exactly why every presence item also
// carries a short TTL (see connect.ts/move.ts): this handler is the fast
// path for a clean disconnect, the TTL is the backstop for everything else.
export const handler: APIGatewayProxyWebsocketHandlerV2 = async (event: APIGatewayProxyWebsocketEventV2) => {
  const { connectionId } = event.requestContext;
  const tableName = requiredEnv("PRESENCE_TABLE_NAME");

  const result = await ddb.send(
    new GetCommand({ TableName: tableName, Key: { pk: `CONNECTION#${connectionId}`, sk: "META" } })
  );
  const connectionItem = result.Item as ConnectionItem | undefined;
  if (!connectionItem) return { statusCode: 200, body: "already gone" };

  await ddb.send(
    new TransactWriteCommand({
      TransactItems: [
        {
          Delete: {
            TableName: tableName,
            Key: { pk: corridorPartitionKey(connectionItem.corridorId), sk: riderSortKey(connectionItem.z, connectionId) },
          },
        },
        { Delete: { TableName: tableName, Key: { pk: `CONNECTION#${connectionId}`, sk: "META" } } },
      ],
    })
  );

  const nearby = await queryNearbyRiders(connectionItem.z, connectionId);

  await Promise.all(
    nearby.map((r) =>
      postToConnectionSafe(r.connectionId, r.corridorId, r.sk, {
        type: "leave",
        id: connectionId,
      })
    )
  );

  return { statusCode: 200, body: "disconnected" };
};
