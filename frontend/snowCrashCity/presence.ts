// Dispatcher between the two presence backends - TheStreet.tsx only ever
// imports from here, never from partyKitPresence.ts/awsPresence.ts
// directly, so it never needs to know which one is actually connected.
//
// NEXT_PUBLIC_STREET_PRESENCE_BACKEND defaults to "partykit" deliberately:
// the AWS backend needs a real burn-in period (load-tested, deployed,
// watched under real traffic) before it's trusted with production visitors
// - see the "dual-run, not flag-day" migration plan. Flip the env var to
// "aws" only after that verification, not as part of shipping this code.
import { connectPartyKitPresence } from "./partyKitPresence";
import { connectAwsPresence } from "./awsPresence";
import type { PresenceConnection, PresenceRow } from "./presenceTypes";

export { getCitySessionId } from "./presenceTypes";
export type { PresenceConnection, PresenceRow, RiderState } from "./presenceTypes";

export function connectPresence(onUpdate: (rows: PresenceRow[]) => void): PresenceConnection {
  const backend = process.env.NEXT_PUBLIC_STREET_PRESENCE_BACKEND;
  return backend === "aws" ? connectAwsPresence(onUpdate) : connectPartyKitPresence(onUpdate);
}
