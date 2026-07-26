/**
 * DynamoDB-backed plaza object store - the AWS-native counterpart to
 * lib/street3DObjects.ts (Turso), selected by the same
 * NEXT_PUBLIC_STREET_PRESENCE_BACKEND flag that picks the presence
 * transport. Same one-podium-per-IP, replace-on-reupload,
 * DAILY_UPLOAD_LIMIT-per-day semantics as the Turso version - see that
 * file's header comment for the product rules this implements.
 *
 * The "reset to 1 on a new day, else atomically increment" logic doesn't
 * have a single-UpdateExpression DynamoDB equivalent (SQL's CASE-based
 * daily_count = daily_count + 1 has no DynamoDB analogue when the branch
 * itself needs to change what's being set) - see upsertStreet3DObjectForIp
 * for the two-conditional-attempt pattern this uses instead, and why a
 * naive single precompute-then-write would let concurrent requests
 * undercount and slip past the cap.
 */
import { GetCommand, PutCommand, UpdateCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { ddb, requiredEnv } from "./awsClients";
import { hashIp } from "./ipHash";
import type { Street3DObjectRow } from "@/lib/street3DObjects";

export const DAILY_UPLOAD_LIMIT = 10;
const ALL_OBJECTS_GSI = "AllObjectsIndex";
const PODIUM_COUNTER_KEY = { pk: "COUNTER#PODIUM", sk: "META" };

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function tableName(): string {
  return requiredEnv("STREET_OBJECTS_TABLE_NAME");
}

interface ObjectItem {
  pk: string;
  sk: "META";
  gsiPk: "ALL_OBJECTS";
  podiumSlot: number;
  modelUrl: string;
  name: string | null;
  s3Key: string;
  dailyCount: number;
  dailyCountDate: string;
}

function toRow(item: ObjectItem): Street3DObjectRow {
  return { id: item.podiumSlot, slotIndex: item.podiumSlot, modelUrl: item.modelUrl, name: item.name, createdAt: item.dailyCountDate };
}

async function nextPodiumSlot(): Promise<number> {
  const result = await ddb().send(
    new UpdateCommand({
      TableName: tableName(),
      Key: PODIUM_COUNTER_KEY,
      UpdateExpression: "ADD #value :incr",
      ExpressionAttributeNames: { "#value": "value" },
      ExpressionAttributeValues: { ":incr": 1 },
      ReturnValues: "UPDATED_NEW",
    })
  );
  return Number(result.Attributes?.value ?? 1);
}

export async function listStreet3DObjectsAws(): Promise<Street3DObjectRow[]> {
  const result = await ddb().send(
    new QueryCommand({
      TableName: tableName(),
      IndexName: ALL_OBJECTS_GSI,
      KeyConditionExpression: "gsiPk = :gsiPk",
      ExpressionAttributeValues: { ":gsiPk": "ALL_OBJECTS" },
      Limit: 2000, // same safety cap as the Turso version
    })
  );
  return ((result.Items ?? []) as ObjectItem[]).map(toRow);
}

export interface UpsertResult {
  row: Street3DObjectRow | null;
  limited: boolean;
  previousS3Key: string | null;
}

export async function upsertStreet3DObjectForIpAws(data: { ip: string; modelUrl: string; s3Key: string; name?: string }): Promise<UpsertResult> {
  const ipHash = hashIp(data.ip);
  const pk = `OBJECT#${ipHash}`;
  const today = todayUtc();

  // First upload from this IP: claim the identity with a not-exists guard
  // (protects against two simultaneous first-uploads from the same IP
  // racing each other), then a fresh podium slot.
  const podiumSlot = await nextPodiumSlotIfNeeded();
  async function nextPodiumSlotIfNeeded(): Promise<number | null> {
    const existing = await ddb().send(new GetCommand({ TableName: tableName(), Key: { pk, sk: "META" } }));
    return existing.Item ? null : await nextPodiumSlot();
  }

  if (podiumSlot !== null) {
    const item: ObjectItem = {
      pk,
      sk: "META",
      gsiPk: "ALL_OBJECTS",
      podiumSlot,
      modelUrl: data.modelUrl,
      name: data.name ?? null,
      s3Key: data.s3Key,
      dailyCount: 1,
      dailyCountDate: today,
    };
    try {
      await ddb().send(
        new PutCommand({
          TableName: tableName(),
          Item: item,
          ConditionExpression: "attribute_not_exists(pk)",
        })
      );
      return { row: toRow(item), limited: false, previousS3Key: null };
    } catch (err) {
      if (!(err instanceof ConditionalCheckFailedException)) throw err;
      // Lost the race to claim this IP's identity - someone else's request
      // for the same IP landed first. Fall through to the update path below,
      // which now finds a real existing item. The podium slot allocated
      // above is abandoned when this happens: slot numbers are never reused,
      // so the plaza row permanently skips one pedestal position
      // (objectPlaza.ts's pedestalPosition spaces by slotIndex). Rare - two
      // first-ever uploads from the same IP racing - and purely cosmetic, so
      // not worth a compensating decrement that would reintroduce the very
      // race the atomic counter exists to avoid.
    }
  }

  return replaceExisting(pk, today, data);
}

/**
 * Two conditional attempts, not one precompute-then-write: DynamoDB
 * evaluates a ConditionExpression against the item's live server-side state
 * at commit time, and `dailyCount = dailyCount + :one` is a true atomic
 * relative increment (also evaluated server-side) - so unlike a
 * precomputed literal count, concurrent requests can't both compute the
 * same "next" value and silently undercount past the cap.
 */
async function replaceExisting(pk: string, today: string, data: { modelUrl: string; s3Key: string; name?: string }): Promise<UpsertResult> {
  const existing = await ddb().send(new GetCommand({ TableName: tableName(), Key: { pk, sk: "META" } }));
  const existingItem = existing.Item as ObjectItem | undefined;
  if (!existingItem) return { row: null, limited: false, previousS3Key: null };

  const baseSet = "SET modelUrl = :url, #name = :name, s3Key = :key";
  const baseValues = { ":url": data.modelUrl, ":name": data.name ?? null, ":key": data.s3Key };
  const names = { "#name": "name" };

  try {
    // Attempt 1: same UTC day, still under the cap - true atomic increment.
    const result = await ddb().send(
      new UpdateCommand({
        TableName: tableName(),
        Key: { pk, sk: "META" },
        UpdateExpression: `${baseSet}, dailyCount = dailyCount + :one`,
        ConditionExpression: "dailyCountDate = :today AND dailyCount < :limit",
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: { ...baseValues, ":today": today, ":limit": DAILY_UPLOAD_LIMIT, ":one": 1 },
        ReturnValues: "ALL_NEW",
      })
    );
    return { row: toRow(result.Attributes as ObjectItem), limited: false, previousS3Key: existingItem.s3Key };
  } catch (err) {
    if (!(err instanceof ConditionalCheckFailedException)) throw err;
  }

  try {
    // Attempt 2: the day genuinely rolled over - atomic reset to 1. Only
    // succeeds if dailyCountDate really is stale, so it can't be used to
    // bypass the cap on the same day even under a race with attempt 1.
    const result = await ddb().send(
      new UpdateCommand({
        TableName: tableName(),
        Key: { pk, sk: "META" },
        UpdateExpression: `${baseSet}, dailyCount = :one, dailyCountDate = :today`,
        ConditionExpression: "dailyCountDate <> :today",
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: { ...baseValues, ":today": today, ":one": 1 },
        ReturnValues: "ALL_NEW",
      })
    );
    return { row: toRow(result.Attributes as ObjectItem), limited: false, previousS3Key: existingItem.s3Key };
  } catch (err) {
    if (!(err instanceof ConditionalCheckFailedException)) throw err;
    return { row: null, limited: true, previousS3Key: null };
  }
}

export async function getRemainingUploadsForIpAws(ip: string): Promise<number> {
  const result = await ddb().send(new GetCommand({ TableName: tableName(), Key: { pk: `OBJECT#${hashIp(ip)}`, sk: "META" } }));
  const item = result.Item as ObjectItem | undefined;
  if (!item) return DAILY_UPLOAD_LIMIT;
  const usedToday = item.dailyCountDate === todayUtc() ? item.dailyCount : 0;
  return Math.max(0, DAILY_UPLOAD_LIMIT - usedToday);
}
