import type { APIGatewayEventWebsocketRequestContextV2 } from "aws-lambda";

/**
 * @types/aws-lambda's APIGatewayEventWebsocketRequestContextV2 omits
 * `identity.sourceIp`, but AWS's own docs confirm it's a real, populated
 * field for WebSocket APIs (identity.sourceIp - "the source IP address of
 * the immediate TCP connection"):
 * https://docs.aws.amazon.com/apigateway/latest/developerguide/apigateway-websocket-api-mapping-template-reference.html
 * Verified against that doc directly rather than assumed, since this is
 * exactly the kind of AWS SDK/API detail that's easy to get wrong from
 * training data alone. This type fills the gap without touching the
 * installed package.
 */
export interface WebsocketRequestContextWithIdentity extends APIGatewayEventWebsocketRequestContextV2 {
  identity: {
    sourceIp: string;
  };
}

export function sourceIpFrom(requestContext: APIGatewayEventWebsocketRequestContextV2): string {
  const withIdentity = requestContext as WebsocketRequestContextWithIdentity;
  return withIdentity.identity?.sourceIp || "unknown";
}
