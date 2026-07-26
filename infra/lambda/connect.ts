import type { APIGatewayProxyWebsocketEventV2, APIGatewayProxyWebsocketHandlerV2 } from "aws-lambda";
import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { ddb, requiredEnv } from "./shared/db";
import { corridorIdForPosition, corridorPartitionKey, riderSortKey } from "../../lib/streetPresence/corridor";
import { coarseGeoTag } from "../../lib/streetPresence/geoTag";
import { riderPayload, type ConnectionItem, type RiderItem } from "./shared/types";
import { queryNearbyRiders } from "./shared/spatialQuery";
import { postToConnectionSafe } from "./shared/broadcast";
import { sourceIpFrom } from "./shared/websocketEvent";

const PRESENCE_TTL_SECONDS = 30;

// Matches the old PartyKit server's onConnect default exactly: every new
// rider spawns at the origin in "train" state - the client corrects this to
// their real position on the first move message it sends (see
// TheStreet.tsx's initial virtualizeEmbeds/riderState setup, which assumes
// the same "starts on the train" default).
const SPAWN_X = 0;
const SPAWN_Z = 0;

export const handler: APIGatewayProxyWebsocketHandlerV2 = async (event: APIGatewayProxyWebsocketEventV2) => {
  const { connectionId } = event.requestContext;
  const geoTag = coarseGeoTag(sourceIpFrom(event.requestContext));
  const now = new Date().toISOString();
  const ttl = Math.floor(Date.now() / 1000) + PRESENCE_TTL_SECONDS;
  const corridorId = corridorIdForPosition(SPAWN_Z);

  const riderItem: RiderItem = {
    pk: corridorPartitionKey(corridorId),
    sk: riderSortKey(SPAWN_Z, connectionId),
    connectionId,
    corridorId,
    x: SPAWN_X,
    z: SPAWN_Z,
    yaw: 0,
    state: "train",
    boardedAt: now,
    geoTag,
    lastSeen: now,
    ttl,
  };

  const connectionItem: ConnectionItem = {
    pk: `CONNECTION#${connectionId}`,
    sk: "META",
    connectionId,
    corridorId,
    x: SPAWN_X,
    z: SPAWN_Z,
    yaw: 0,
    state: "train",
    boardedAt: now,
    geoTag,
    connectedAt: now,
    lastSeen: now,
    ttl,
  };

  const tableName = requiredEnv("PRESENCE_TABLE_NAME");
  await ddb.send(
    new TransactWriteCommand({
      TransactItems: [
        { Put: { TableName: tableName, Item: riderItem } },
        { Put: { TableName: tableName, Item: connectionItem } },
      ],
    })
  );

  // Deliberately does NOT postToConnection back to this connectionId here.
  // AWS API Gateway WebSocket connections aren't reliably ready to receive
  // PostToConnection calls from within their own $connect invocation - doing
  // so throws GoneException, which fails the Lambda invocation, which makes
  // API Gateway reject the entire handshake (every connection attempt
  // failed until this was caught - see move.ts, which sends the initial
  // snapshot instead, safely after the connection is fully established).
  const nearby = await queryNearbyRiders(SPAWN_Z, connectionId);

  await Promise.all(
    nearby.map((r) =>
      postToConnectionSafe(r.connectionId, r.corridorId, r.sk, {
        type: "join",
        rider: riderPayload(connectionId, riderItem),
      })
    )
  );

  return { statusCode: 200, body: "connected" };
};
