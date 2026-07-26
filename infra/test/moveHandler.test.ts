/**
 * Handler-level tests for the move Lambda's merge/race logic - the pure
 * spatial math has its own tests (corridor.test.ts), but every bug this
 * redesign has actually had lived in the handler's read-modify-write and
 * broadcast decisions, so those paths are exercised here against a mocked
 * DynamoDB client.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";

interface CapturedCommand {
  input: Record<string, any>;
}

const mocks = vi.hoisted(() => {
  const state = {
    prevItem: undefined as unknown,
    queryItems: [] as Record<string, unknown>[],
    transactError: undefined as Error | undefined,
    captured: [] as { input: Record<string, any> }[],
  };
  const send = vi.fn(async (cmd: { input: Record<string, any> }) => {
    state.captured.push(cmd);
    if (cmd.input.TransactItems) {
      if (state.transactError) throw state.transactError;
      return {};
    }
    if (cmd.input.KeyConditionExpression) {
      return { Items: state.queryItems };
    }
    return { Item: state.prevItem };
  });
  const post = vi.fn(async (..._args: unknown[]) => undefined);
  return { state, send, post };
});

vi.mock("../lambda/shared/db", () => ({
  ddb: { send: mocks.send },
  requiredEnv: () => "test-table",
}));
vi.mock("../lambda/shared/broadcast", () => ({
  postToConnectionSafe: mocks.post,
}));

import { handler } from "../lambda/move";
import { coarseGeoTag } from "../../lib/streetPresence/geoTag";
import { corridorIdForPosition, corridorPartitionKey, riderSortKey } from "../../lib/streetPresence/corridor";
import type { ConnectionItem } from "../lambda/shared/types";

const CONNECTION_ID = "conn-1";
const SOURCE_IP = "203.0.113.9";

function moveEvent(body: unknown): unknown {
  return {
    requestContext: { connectionId: CONNECTION_ID, identity: { sourceIp: SOURCE_IP } },
    body: typeof body === "string" ? body : JSON.stringify(body),
  };
}

const invoke = handler as unknown as (event: unknown) => Promise<{ statusCode: number; body: string }>;

function prevItem(overrides: Partial<ConnectionItem> = {}): ConnectionItem {
  const now = Date.now();
  return {
    pk: `CONNECTION#${CONNECTION_ID}`,
    sk: "META",
    connectionId: CONNECTION_ID,
    corridorId: corridorIdForPosition(0),
    x: 0,
    z: 0,
    yaw: 0,
    state: "walking",
    boardedAt: null,
    geoTag: "203.0.GHOST.WRAITH",
    connectedAt: new Date(now - 60_000).toISOString(),
    lastSeen: new Date(now - 1000).toISOString(),
    ttl: Math.floor(now / 1000) + 30,
    ...overrides,
  };
}

function capturedTransacts() {
  return mocks.state.captured.filter((c) => c.input.TransactItems) as CapturedCommand[];
}
function capturedQueries() {
  return mocks.state.captured.filter((c) => c.input.KeyConditionExpression) as CapturedCommand[];
}

beforeEach(() => {
  mocks.state.prevItem = undefined;
  mocks.state.queryItems = [];
  mocks.state.transactError = undefined;
  mocks.state.captured = [];
  mocks.send.mockClear();
  mocks.post.mockClear();
});

describe("move handler", () => {
  it("ignores non-move and unparseable messages without touching the table", async () => {
    expect((await invoke(moveEvent({ type: "ping" }))).body).toBe("ignored");
    expect((await invoke(moveEvent("not json"))).body).toBe("ignored");
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("re-registers a connection whose META expired instead of dropping it invisible", async () => {
    mocks.state.prevItem = undefined; // TTL took the META item mid-connection
    const nearbyRider = { ...prevItem(), connectionId: "conn-2", pk: corridorPartitionKey(0), sk: riderSortKey(50, "conn-2") };
    mocks.state.queryItems = [nearbyRider];

    const result = await invoke(moveEvent({ type: "move", x: 3, z: 40, yaw: 1, state: "walking" }));
    expect(result.body).toBe("ok");

    const [transact] = capturedTransacts();
    expect(transact).toBeDefined();
    const items = transact.input.TransactItems;
    expect(items).toHaveLength(2);
    const metaPut = items.find((i: any) => i.Put?.Item?.sk === "META").Put;
    // Serialized against a concurrent re-register for the same connection.
    expect(metaPut.ConditionExpression).toBe("attribute_not_exists(pk)");
    // Identity is rebuilt exactly like connect.ts would build it.
    expect(metaPut.Item.geoTag).toBe(coarseGeoTag(SOURCE_IP));
    // The next move must NOT read as a first move (lastSeen === connectedAt
    // is the is-first-move signal, and the snapshot already went out here).
    expect(metaPut.Item.lastSeen).not.toBe(metaPut.Item.connectedAt);

    const snapshot = mocks.post.mock.calls.find((c) => (c[3] as { type: string }).type === "snapshot");
    expect(snapshot).toBeDefined();
    expect(snapshot![0]).toBe(CONNECTION_ID);
    const moveBroadcast = mocks.post.mock.calls.find((c) => (c[3] as { type: string }).type === "move");
    expect(moveBroadcast![0]).toBe("conn-2");
  });

  it("drops moves arriving under the per-connection rate floor", async () => {
    mocks.state.prevItem = prevItem({ lastSeen: new Date(Date.now() - 50).toISOString() });

    const result = await invoke(moveEvent({ type: "move", x: 1, z: 1, yaw: 0, state: "walking" }));
    expect(result.body).toBe("rate limited");
    expect(capturedTransacts()).toHaveLength(0);
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("exempts the first move from the rate floor and sends the snapshot", async () => {
    const connectedAt = new Date(Date.now() - 30).toISOString();
    mocks.state.prevItem = prevItem({ connectedAt, lastSeen: connectedAt });

    const result = await invoke(moveEvent({ type: "move", x: 1, z: 1, yaw: 0, state: "walking" }));
    expect(result.body).toBe("ok");
    const snapshot = mocks.post.mock.calls.find((c) => (c[3] as { type: string }).type === "snapshot");
    expect(snapshot).toBeDefined();
  });

  it("drops cleanly when a concurrent move wins the compare-and-swap", async () => {
    mocks.state.prevItem = prevItem();
    mocks.state.transactError = new TransactionCanceledException({ message: "canceled", $metadata: {} });

    const result = await invoke(moveEvent({ type: "move", x: 1, z: 300, yaw: 0, state: "walking" }));
    expect(result.body).toBe("superseded");
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("uses an in-place conditional update for a same-bucket move", async () => {
    const prev = prevItem();
    mocks.state.prevItem = prev;

    // z 0 -> 1 stays in the same 10-unit sort-key bucket and corridor.
    const result = await invoke(moveEvent({ type: "move", x: 2, z: 1, yaw: 0.5, state: "walking" }));
    expect(result.body).toBe("ok");

    const items = capturedTransacts()[0].input.TransactItems;
    expect(items).toHaveLength(2);
    expect(items[0].Update.UpdateExpression).toContain("SET x = :x");
    const metaPut = items[1].Put;
    expect(metaPut.ConditionExpression).toBe("lastSeen = :prevLastSeen");
    expect(metaPut.ExpressionAttributeValues[":prevLastSeen"]).toBe(prev.lastSeen);
  });

  it("moves the rider item atomically (write-before-delete) across buckets, still CAS-guarded", async () => {
    const prev = prevItem();
    mocks.state.prevItem = prev;

    // z 0 -> 8 crosses a bucket boundary (bucket size 10, round-based).
    const result = await invoke(moveEvent({ type: "move", x: 2, z: 8, yaw: 0.5, state: "walking" }));
    expect(result.body).toBe("ok");

    const items = capturedTransacts()[0].input.TransactItems;
    expect(items).toHaveLength(3);
    expect(items[0].Put.Item.sk).toBe(riderSortKey(8, CONNECTION_ID));
    expect(items[1].Delete.Key).toEqual({ pk: corridorPartitionKey(prev.corridorId), sk: riderSortKey(prev.z, CONNECTION_ID) });
    expect(items[2].Put.ConditionExpression).toBe("lastSeen = :prevLastSeen");
  });

  it("filters TTL-expired items out of every nearby query", async () => {
    mocks.state.prevItem = prevItem();
    await invoke(moveEvent({ type: "move", x: 1, z: 1, yaw: 0, state: "walking" }));

    const queries = capturedQueries();
    expect(queries.length).toBeGreaterThan(0);
    for (const q of queries) {
      expect(q.input.FilterExpression).toBe("#ttl > :now");
      expect(typeof q.input.ExpressionAttributeValues[":now"]).toBe("number");
    }
  });
});
