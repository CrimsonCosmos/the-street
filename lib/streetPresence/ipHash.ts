import crypto from "crypto";

// Same approach as lib/street3DObjects.ts's hashIp (salted so it can't be
// reversed back to raw IPs via a rainbow table) - kept as its own tiny
// module since both the Turso-backed and DynamoDB-backed object stores need
// it during the dual-run migration period.
export function hashIp(ip: string): string {
  const salt = process.env.STREET_OBJECT_IP_SALT || "dev-ip-salt";
  return crypto.createHash("sha256").update(`${salt}|${ip}`).digest("hex");
}
