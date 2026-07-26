import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { S3Client } from "@aws-sdk/client-s3";
import { ApiGatewayManagementApiClient } from "@aws-sdk/client-apigatewaymanagementapi";
import { awsCredentialsProvider } from "@vercel/oidc-aws-credentials-provider";

/**
 * Shared AWS clients for the Next.js API routes (app/api/street-objects/*)
 * that talk to AWS directly, using Vercel's OIDC federation instead of a
 * long-lived access key sitting in an env var - see
 * infra/lib/vercel-access-construct.ts for the IAM role side of this, and
 * https://vercel.com/docs/oidc/aws for how the credential exchange works.
 * Not used by anything under infra/lambda/ - those get credentials
 * automatically from their own Lambda execution role.
 */

function credentials() {
  return awsCredentialsProvider({
    audience: "sts.amazonaws.com",
    roleArn: requiredEnv("AWS_ROLE_ARN"),
  });
}

export function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
}

let ddbClient: DynamoDBDocumentClient | undefined;
export function ddb(): DynamoDBDocumentClient {
  if (!ddbClient) {
    ddbClient = DynamoDBDocumentClient.from(
      new DynamoDBClient({ region: requiredEnv("AWS_REGION"), credentials: credentials() }),
      { marshallOptions: { removeUndefinedValues: true } }
    );
  }
  return ddbClient;
}

let s3ClientInstance: S3Client | undefined;
export function s3(): S3Client {
  if (!s3ClientInstance) {
    s3ClientInstance = new S3Client({ region: requiredEnv("AWS_REGION"), credentials: credentials() });
  }
  return s3ClientInstance;
}

let managementClient: ApiGatewayManagementApiClient | undefined;
export function apiGatewayManagementApi(): ApiGatewayManagementApiClient {
  if (!managementClient) {
    managementClient = new ApiGatewayManagementApiClient({
      region: requiredEnv("AWS_REGION"),
      credentials: credentials(),
      endpoint: requiredEnv("STREET_WEBSOCKET_CALLBACK_URL"),
    });
  }
  return managementClient;
}
