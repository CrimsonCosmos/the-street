# the-street

A real-time multiplayer 3D city that every other page on the site gets
embedded into as a building. Visitors walk around as avatars, see each
other move live, upload objects into a shared plaza, and can walk into any
building to load that project as a live same-origin iframe on its face.

Extracted from [ramandu.com](https://www.ramandu.com) (source repo:
[wintern-next](https://github.com/CrimsonCosmos/wintern-next)) — reached
directly at `red.ramandu.com`, or via the apex domain's automatic
device-class routing (desktop/tablet/TV → THE STREET, phone → the plain
site at `blue.ramandu.com`).

## Layout

- **`frontend/`** — `TheStreet.tsx` (the Three.js city: player movement,
  building placement, fog-based LOD, the embed iframes), `TheArchive.tsx`
  (an in-city index of archived/retired projects), and
  `snowCrashCity/` (buildings, the train, atmosphere/fog, filler buildings,
  the object plaza, presence rendering, ghost/departed-rider fade-out, RNG).
- **`api/`** — the five Next.js route handlers this depends on:
  `street-objects` (plaza object CRUD + moderation), `street-stats` (gate
  funnel + top-visited-building analytics), `city-images` (building-face
  image uploads), `track`/`track-embed` (event analytics).
- **`realtime/presence.ts`** — the production real-time backend: a
  [PartyKit](https://www.partykit.io/) room tracking every connected
  rider's position/state, broadcasting moves to nearby riders only.
- **`lib/`** — supporting modules: rate limiting, the Turso DB client,
  building-image storage, plaza-object storage, and `streetPresence/*` (the
  AWS-native presence implementation's shared helpers — corridor sharding,
  geo-tagging, staleness/TTL logic).
- **`infra/`** — a **complete, separately-versioned, self-contained** AWS
  CDK app: an alternative realtime presence/plaza backend (API Gateway
  WebSocket API + Lambda + DynamoDB instead of PartyKit, S3+CloudFront
  instead of Vercel Blob, Vercel OIDC federation instead of static AWS
  keys), fully built and tested but **deliberately not deployed** — read
  `infra/README.md` for the full story of why it was built, why PartyKit
  won anyway, and the four real correctness bugs the DynamoDB rework
  surfaced and fixed. This part **is** runnable standalone:
  `cd infra && npm ci && npm test && npm run build`.

## Two presence backends, one interface

THE STREET can run its realtime layer on either PartyKit+Turso (the default,
`realtime/presence.ts` + `lib/`) or the AWS stack above
(`lib/streetPresence/*` + `infra/`), selected at runtime via
`NEXT_PUBLIC_STREET_PRESENCE_BACKEND`. Everything outside the swapped layer —
the city, the plaza, the embeds — is identical either way.

## Note on sync

This is a periodic snapshot of the source published from the
[wintern-next](https://github.com/CrimsonCosmos/wintern-next) monorepo, not
a live two-way mirror. `frontend/`, `api/`, and `lib/` (outside `infra/`)
depend on the wintern-next Next.js app shell, global styles, and a live
Turso database/Vercel Blob store — they're included for reading the
architecture, not for running standalone. `infra/` is the one part that
genuinely stands alone (its own `package.json`, tests, and README).
