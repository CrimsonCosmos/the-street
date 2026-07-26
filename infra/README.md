# THE STREET's AWS backend — status and why it isn't in production

## What this is

An AWS-native alternative to THE STREET's realtime presence/plaza backend:

- **Presence**: API Gateway WebSocket API + Lambda (`connect`/`move`/`disconnect`) + DynamoDB, sharded into corridors along the street's z-axis so a move only queries/broadcasts to nearby riders instead of every connected visitor (see `lib/streetPresence/corridor.ts`).
- **Plaza objects**: presigned-POST uploads straight to S3, served through CloudFront, replacing Vercel Blob — content-addressed keys, near-perfect cache hit ratios, free S3→CloudFront egress.
- **Access**: Vercel OIDC federation (`AssumeRoleWithWebIdentity`) instead of long-lived AWS keys sitting in an env var.
- **Ops**: CloudWatch alarms (errors/throttles/5xx/invocation-rate), a cost budget with forecasted + actual thresholds, all as CDK (`infra/lib/*-construct.ts`).

Selected at runtime via `NEXT_PUBLIC_STREET_PRESENCE_BACKEND` (`"aws"` vs. the default, PartyKit/Turso).

## Current status: built, tested, **not deployed**

The live CDK stack (`WinternStreetStack`) was deployed, hardened (see the bug-fix history below), then deliberately torn down (`cdk destroy`). It is not running in AWS. Redeploying from this same source (`cd infra && npx cdk deploy`) reproduces it in minutes if it's ever needed again — nothing here is stale or half-finished, it was working end-to-end before being taken down.

## Why it isn't the production backend

An architecture review of this exact system concluded the serverless substrate was the wrong choice for a stateful realtime workload:

- Presence data has a ~30-second lifetime and no durability requirement, but was being written to a durable, per-request-billed database on every ~150ms tick — a stateful in-memory process (which is what PartyKit already is) is the architecturally correct fit, not a workaround.
- Corridor sharding fixed *query breadth*, not the underlying *per-packet billing* problem — fan-out cost still scales with rider density, and every hop is metered (`PostToConnection`, Lambda invocation, DynamoDB write). A cluster of riders in the plaza could cost real money per second; PartyKit's worst case is a CPU problem in one process, not a billing incident.
- Reworking a corridor-sharded, per-connection-item DynamoDB model to properly track "who saw whom last" surfaced (and required fixing) four real correctness bugs during the build — permanently-stuck ghost riders when a connection exits someone's notify window, an invisibility cliff after backgrounding a tab, TTL-expired items lingering in query results, and a race in concurrent move messages. All four are fixed and covered by `infra/test/moveHandler.test.ts` and `infra/test/staleness.test.ts` — but their existence is itself evidence that the substrate fights the problem instead of fitting it.

PartyKit — a stateful Durable-Object-backed room holding presence in memory — has none of these failure modes by construction, has served 100% of THE STREET's real traffic, and costs $0.

## Why this code is being kept anyway

This was built deliberately, as a from-scratch exercise in AWS-native realtime infrastructure — OIDC federation, WebSocket API Gateway, DynamoDB spatial partitioning, S3+CloudFront, CDK observability — independent of whether it ended up as THE STREET's production backend. It stays in the repo, tested and documented, as a demonstrated (not decorative) alternative: the code, the tests, and this writeup are the artifact, not a live endpoint nobody visits.
