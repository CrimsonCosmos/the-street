#!/usr/bin/env node
import "source-map-support/register";
import { App } from "aws-cdk-lib";
import { StreetStack } from "../lib/street-stack";
import { StreetStandbyStack } from "../lib/street-standby-stack";

const app = new App();

const PRIMARY_REGION = process.env.CDK_DEFAULT_REGION || "us-east-1";
const SECONDARY_REGION = "us-west-2";
const STAGE_NAME = "prod";

// Fixed, already-deployed - the presence table was created before this
// multi-region work started and keeps a CDK-auto-generated name; Global
// Table replicas MUST share that exact name across regions, and the standby
// stack (deployed independently, in a different region) can't resolve a
// live CDK cross-stack token for it - see presence-standby-construct.ts.
const PRIMARY_PRESENCE_TABLE_NAME = "WinternStreetStack-PresencePresenceTable6D1EE5A3-F147EC6IW4LA";

// These three are only known AFTER the standby stack below has been
// deployed at least once (read them from its CfnOutputs) - pass them via
// `-c` context flags on a subsequent `cdk deploy WinternStreetStack`, e.g.:
//   cdk deploy WinternStreetStack \
//     -c standbyBucketName=<ObjectsReplicaBucketNameOutput> \
//     -c standbyWsDomain=<StandbyWebSocketDomainOutput>
// Left undefined here (first deploy of this file) means: Global Tables +
// standby compute exist, but object replication and DNS failover aren't
// wired up yet - see street-stack.ts's optional props for what each unlocks.
const standbyBucketName = app.node.tryGetContext("standbyBucketName");
const standbyWsDomain = app.node.tryGetContext("standbyWsDomain");

// Values specific to this project - see infra/README.md for how these were
// determined (team slug and project name come from the Vercel dashboard URL
// and `vercel project ls`, already confirmed earlier in this project).
new StreetStack(app, "WinternStreetStack", {
  stageName: STAGE_NAME,
  vercelTeamSlug: "dylan-gehls-projects",
  vercelProjectName: "wintern-next",
  // "development" (next dev locally) is deliberately excluded - OIDC tokens
  // only exist in actual Vercel-hosted environments anyway, so local dev
  // can't use this role regardless; being explicit here documents that as a
  // decision, not an oversight.
  vercelEnvironments: ["production", "preview"],
  vercelOriginDomain: "www.ramandu.com",
  // *.vercel.app covers every preview deployment (a new subdomain each
  // time) - needed to burn-in test the presigned-upload flow on preview
  // before it's ever trusted on the real domains.
  allowedUploadOrigins: ["https://www.ramandu.com", "https://ramandu.com", "http://localhost:3000", "https://*.vercel.app"],
  budgetNotificationEmail: "dylangehl31@gmail.com",
  budgetMonthlyLimitUsd: 15,
  replicaRegions: [SECONDARY_REGION],
  replicationDestinationBucketName: standbyBucketName,
  standbyDns: standbyWsDomain
    ? {
        zoneName: "aws.ramandu.com",
        wsRecordName: "street-ws",
        secondaryRegionWsDomain: standbyWsDomain,
        secondaryStageName: STAGE_NAME,
      }
    : undefined,
  env: {
    // Uses whatever account/region `aws configure` set up - explicit here
    // (rather than the CDK default of "environment-agnostic") so IAM OIDC
    // conditions and ARNs resolve to real values at synth time, not tokens.
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: PRIMARY_REGION,
  },
});

// Deploy this SECOND region independently: `cdk deploy WinternStreetStandbyStack`.
// Depends only on the primary presence table already existing with its
// Global Table replica configured (i.e. WinternStreetStack must have been
// deployed at least once with replicaRegions including SECONDARY_REGION
// before this succeeds) - see street-standby-stack.ts.
new StreetStandbyStack(app, "WinternStreetStandbyStack", {
  stageName: STAGE_NAME,
  presenceTableName: PRIMARY_PRESENCE_TABLE_NAME,
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: SECONDARY_REGION,
  },
});
