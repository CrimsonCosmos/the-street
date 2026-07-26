import type { APIGatewayProxyWebsocketEventV2, APIGatewayProxyWebsocketHandlerV2 } from "aws-lambda";
import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { ddb, requiredEnv } from "./shared/db";
import { corridorIdForPosition, corridorPartitionKey, riderSortKey, sameSortKeyBucket } from "../../lib/streetPresence/corridor";
import { clampX, clampZ } from "../../lib/streetPresence/clamp";
import { coarseGeoTag } from "../../lib/streetPresence/geoTag";
import { riderPayload, type ConnectionItem, type RiderItem, type RiderState } from "./shared/types";
import { queryNearbyRiders } from "./shared/spatialQuery";
import { postToConnectionSafe } from "./shared/broadcast";
import { sourceIpFrom } from "./shared/websocketEvent";

const PRESENCE_TTL_SECONDS = 30;
// Floor between processed moves per connection. A well-behaved client sends
// every 150ms (TheStreet.tsx's NET_SEND_INTERVAL), so even network jitter
// compressing two sends together only ever costs it one dropped move - the
// next one arrives ~150ms later and supersedes it. What this actually
// bounds is abuse: the WebSocket has no auth, and without a floor a script
// could pump thousands of moves/sec through a single connection, each one a
// metered Lambda invocation + DynamoDB transaction + fan-out.
const MIN_MOVE_INTERVAL_MS = 100;

interface MoveMessage {
  type?: string;
  x?: number;
  z?: number;
  yaw?: number;
  state?: string;
}

export const handler: APIGatewayProxyWebsocketHandlerV2 = async (event: APIGatewayProxyWebsocketEventV2) => {
  const { connectionId } = event.requestContext;
  const tableName = requiredEnv("PRESENCE_TABLE_NAME");

  if (typeof event.body !== "string") return { statusCode: 200, body: "ignored" };
  let parsed: MoveMessage;
  try {
    parsed = JSON.parse(event.body);
  } catch {
    return { statusCode: 200, body: "ignored" };
  }
  if (parsed.type !== "move") return { statusCode: 200, body: "ignored" };

  const prevResult = await ddb.send(
    new GetCommand({ TableName: tableName, Key: { pk: `CONNECTION#${connectionId}`, sk: "META" } })
  );
  const prev = prevResult.Item as ConnectionItem | undefined;

  const nextX = clampX(Number(parsed.x) || 0);
  const nextZ = clampZ(Number(parsed.z) || 0);
  const nextYaw = Number(parsed.yaw) || 0;
  const nextState: RiderState = parsed.state === "train" ? "train" : "walking";

  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const ttl = Math.floor(nowMs / 1000) + PRESENCE_TTL_SECONDS;
  const nextCorridorId = corridorIdForPosition(nextZ);

  // lastSeen === connectedAt only right after $connect, before any move has
  // updated it - a cheap, exact signal for "this is this connection's first
  // move message". Sending the initial snapshot here (once, not on every
  // move) rather than from connect.ts itself sidesteps the GoneException
  // problem documented there: by the time a move message arrives, the
  // connection is unquestionably established and safe to PostToConnection to.
  const isFirstMove = prev !== undefined && prev.lastSeen === prev.connectedAt;

  // Rate-limit floor (see MIN_MOVE_INTERVAL_MS). First moves are exempt: the
  // client's first frame can legitimately send within 100ms of connect.ts
  // writing the META item, and dropping it would delay the snapshot.
  if (prev && !isFirstMove && nowMs - Date.parse(prev.lastSeen) < MIN_MOVE_INTERVAL_MS) {
    return { statusCode: 200, body: "rate limited" };
  }

  let connectionItem: ConnectionItem;
  let sendSnapshot: boolean;

  try {
    if (!prev) {
      // Re-register. No META item mid-connection means it TTL-expired: the
      // client stopped sending long enough for the 30s TTL to lapse (browsers
      // pause rAF - and therefore the send loop - in background tabs) but
      // the socket itself never closed, and it never will by idling, because
      // sends resume on refocus. Dropping these moves would leave the rider
      // permanently invisible until a manual refresh, so instead rebuild the
      // identity exactly like connect.ts would: geoTag is a pure function of
      // the source IP, which is present on move events too.
      const geoTag = coarseGeoTag(sourceIpFrom(event.requestContext));
      const boardedAt = nextState === "train" ? now : null;
      connectionItem = {
        pk: `CONNECTION#${connectionId}`,
        sk: "META",
        connectionId,
        corridorId: nextCorridorId,
        x: nextX,
        z: nextZ,
        yaw: nextYaw,
        state: nextState,
        boardedAt,
        geoTag,
        // connectedAt is deliberately 1ms behind lastSeen: this invocation
        // is itself handling the "first move" (snapshot goes out below), so
        // the next move must NOT read as first via the equality signal.
        connectedAt: new Date(nowMs - 1).toISOString(),
        lastSeen: now,
        ttl,
      };
      const riderItem: RiderItem = {
        pk: corridorPartitionKey(nextCorridorId),
        sk: riderSortKey(nextZ, connectionId),
        connectionId,
        corridorId: nextCorridorId,
        x: nextX,
        z: nextZ,
        yaw: nextYaw,
        state: nextState,
        boardedAt,
        geoTag,
        lastSeen: now,
        ttl,
      };
      // attribute_not_exists serializes two concurrent re-registers for the
      // same connection: one wins, the loser's transaction cancels and its
      // move is dropped (superseded ~150ms later anyway).
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: [
            { Put: { TableName: tableName, Item: riderItem } },
            { Put: { TableName: tableName, Item: connectionItem, ConditionExpression: "attribute_not_exists(pk)" } },
          ],
        })
      );
      sendSnapshot = true;
    } else {
      const boardedAt = nextState === "train" ? (prev.state === "train" ? prev.boardedAt : now) : null;
      const identityChanged = nextCorridorId !== prev.corridorId || !sameSortKeyBucket(prev.z, nextZ);
      connectionItem = {
        pk: `CONNECTION#${connectionId}`,
        sk: "META",
        connectionId,
        corridorId: nextCorridorId,
        x: nextX,
        z: nextZ,
        yaw: nextYaw,
        state: nextState,
        boardedAt,
        geoTag: prev.geoTag,
        connectedAt: prev.connectedAt,
        lastSeen: now,
        ttl,
      };
      // API Gateway does NOT serialize a connection's messages into Lambda -
      // two moves can run concurrently, and without a guard both would read
      // the same prev and (across a bucket boundary) each write a new rider
      // item while deleting the same old one, stranding a duplicate "clone"
      // until its TTL. Conditioning the META write on lastSeen being exactly
      // what this invocation read makes the transaction a compare-and-swap:
      // the loser cancels cleanly below instead of splitting the rider.
      const metaPut = {
        Put: {
          TableName: tableName,
          Item: connectionItem,
          ConditionExpression: "lastSeen = :prevLastSeen",
          ExpressionAttributeValues: { ":prevLastSeen": prev.lastSeen },
        },
      };
      if (identityChanged) {
        const newRiderItem: RiderItem = {
          pk: corridorPartitionKey(nextCorridorId),
          sk: riderSortKey(nextZ, connectionId),
          connectionId,
          corridorId: nextCorridorId,
          x: nextX,
          z: nextZ,
          yaw: nextYaw,
          state: nextState,
          boardedAt,
          geoTag: prev.geoTag,
          lastSeen: now,
          ttl,
        };
        const oldPk = corridorPartitionKey(prev.corridorId);
        const oldSk = riderSortKey(prev.z, connectionId);
        // Write-before-delete: if these were two separate calls, a rider could
        // briefly vanish from every corridor's query results between them
        // (the exact pop-out bug this whole redesign exists to fix). A
        // transaction makes it atomic - both land or neither does - which is
        // strictly better than ordering alone.
        await ddb.send(
          new TransactWriteCommand({
            TransactItems: [
              { Put: { TableName: tableName, Item: newRiderItem } },
              { Delete: { TableName: tableName, Key: { pk: oldPk, sk: oldSk } } },
              metaPut,
            ],
          })
        );
      } else {
        await ddb.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Update: {
                  TableName: tableName,
                  Key: { pk: corridorPartitionKey(prev.corridorId), sk: riderSortKey(prev.z, connectionId) },
                  UpdateExpression: "SET x = :x, z = :z, yaw = :yaw, #state = :state, boardedAt = :boardedAt, lastSeen = :lastSeen, #ttl = :ttl",
                  ExpressionAttributeNames: { "#state": "state", "#ttl": "ttl" },
                  ExpressionAttributeValues: {
                    ":x": nextX,
                    ":z": nextZ,
                    ":yaw": nextYaw,
                    ":state": nextState,
                    ":boardedAt": boardedAt,
                    ":lastSeen": now,
                    ":ttl": ttl,
                  },
                },
              },
              metaPut,
            ],
          })
        );
      }
      sendSnapshot = isFirstMove;
    }
  } catch (err) {
    // A concurrent move for this same connection won the compare-and-swap
    // (or a concurrent re-register won attribute_not_exists). Drop this one;
    // the winner's state is at most one tick different.
    if (err instanceof TransactionCanceledException) {
      return { statusCode: 200, body: "superseded" };
    }
    throw err;
  }

  const nearby = await queryNearbyRiders(nextZ, connectionId);
  const movedRiderPayload = riderPayload(connectionId, connectionItem);

  await Promise.all([
    ...(sendSnapshot
      ? [
          postToConnectionSafe(connectionId, nextCorridorId, riderSortKey(nextZ, connectionId), {
            type: "snapshot",
            riders: nearby.map((r) => riderPayload(r.connectionId, r)),
          }),
        ]
      : []),
    ...nearby.map((r) =>
      postToConnectionSafe(r.connectionId, r.corridorId, r.sk, {
        type: "move",
        rider: movedRiderPayload,
      })
    ),
  ]);

  return { statusCode: 200, body: "ok" };
};
