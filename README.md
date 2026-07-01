# Prompt Intelligence

AI-powered CRM analytics platform. Prompt Intelligence connects to a company's existing CRM (HubSpot, Pipedrive, or Salesforce) and Google Calendar, ingests deals, contacts, activities, and communication history into a unified data model, and exposes that data through a natural-language query interface. Sales and revenue teams ask questions in plain English and receive answers grounded in their own pipeline data, rather than having to build reports or dashboards by hand.

## Table of Contents

- [Overview](#overview)
- [Architecture](#architecture)
- [Core Concepts](#core-concepts)
- [Database Schema](#database-schema)
- [Project Structure](#project-structure)
- [API Reference](#api-reference)
- [Local Development](#local-development)
- [Environment Variables](#environment-variables)
- [Deployment](#deployment)
- [Roadmap](#roadmap)

## Overview

The system is a single Node.js/Express service that serves three responsibilities:

1. **CRM ingestion** — OAuth-based connectors for HubSpot, Pipedrive, Salesforce, and Google Calendar pull deals, contacts, companies, activities, notes, tasks, and calendar events into a normalized Postgres schema, and keep that data fresh on a recurring schedule.
2. **Natural-language query layer** — user questions are classified by intent, routed to an appropriately sized language model, grounded in a live snapshot of the tenant's CRM data, cached, and logged for quality tracking.
3. **Application surface** — a server-rendered dashboard (contacts, companies, deals, pipeline kanban, tasks, activities, calendar) and a public landing page, both served as static assets from the same Express process.

Every table in the core schema carries a `tenantId`, and every query path filters on it, so a single deployment serves multiple organizations without cross-tenant data leakage.

## Architecture

```mermaid
flowchart TB
    subgraph Client
        Browser["Browser (dashboard / landing page)"]
    end

    subgraph Service["Express application (Railway)"]
        API["HTTP API<br/>auth, users, crm, ai routes"]
        MW["Auth middleware<br/>(Supabase token verification)"]
        AI["AI query layer<br/>intent classification, context build, caching"]
        Sync["CRM sync engine"]
    end

    subgraph Background["BullMQ workers (Redis-backed)"]
        Worker["crm-sync queue<br/>repeatable jobs, 15 min interval"]
    end

    subgraph Data["Data layer"]
        PG[("PostgreSQL<br/>via Prisma")]
        RD[("Redis<br/>Railway add-on")]
    end

    subgraph External["External providers"]
        HS["HubSpot API"]
        PD["Pipedrive API"]
        SF["Salesforce API"]
        GC["Google Calendar API"]
        OAI["OpenAI API"]
        SB["Supabase Auth"]
        RS["Resend (email)"]
    end

    Browser -->|HTTPS| API
    API --> MW
    MW --> SB
    API --> AI
    API --> Sync
    AI --> OAI
    AI --> PG
    Sync --> PG
    Sync --> HS
    Sync --> PD
    Sync --> SF
    Sync --> GC
    API --> Worker
    Worker --> RD
    Worker --> Sync
    API --> RS
```

### Request flow: connecting a CRM

```mermaid
sequenceDiagram
    participant U as User
    participant App as Express API
    participant Provider as CRM Provider (OAuth)
    participant DB as PostgreSQL
    participant Q as BullMQ Queue

    U->>App: GET /auth/{provider}?tenantId=...
    App->>Provider: Redirect to provider authorization URL
    Provider->>U: Consent screen
    U->>Provider: Approve
    Provider->>App: GET /auth/{provider}/callback?code=...&state=tenantId
    App->>Provider: Exchange code for access + refresh token
    Provider-->>App: Tokens
    App->>DB: Upsert Integration record (tokens, expiry)
    App->>App: Trigger full sync (fire-and-forget)
    App->>Q: Register repeatable sync job (every 15 min)
    App-->>U: Redirect to /app?connected=true
```

### Request flow: natural-language query

```mermaid
sequenceDiagram
    participant U as User
    participant App as Express API
    participant Cache as In-memory cache
    participant DB as PostgreSQL
    participant LLM as OpenAI API

    U->>App: POST /auth/query { tenantId, prompt }
    App->>Cache: Look up normalized prompt
    alt Cache hit
        Cache-->>App: Cached answer
    else Cache miss
        App->>DB: Fetch recent contacts, companies, deals, activities, notes
        App->>App: Classify intent (simple vs analysis)
        App->>LLM: Chat completion (model chosen by intent)
        LLM-->>App: Answer + token usage
        App->>DB: Log query (intent, model, tokens, latency)
        App->>Cache: Store answer
    end
    App-->>U: Answer
```

## Core Concepts

### Multi-tenancy

A `Tenant` represents one customer organization. Every CRM record (`Company`, `Contact`, `Deal`, `Activity`, `EmailEvent`, `Note`, `Task`) belongs to exactly one tenant and carries a `crmSource` (`hubspot`, `pipedrive`, `salesforce`, `google_calendar`, or `native`) plus the provider's original `crmId`. The pair `(tenantId, crmSource, crmId)` is unique per record, which allows the same external object to be re-synced idempotently without creating duplicates.

Records created directly in the app (rather than imported from a CRM) use `crmSource: 'native'` with a generated `crmId`.

### CRM sync engine

Each provider integration (`src/crm/<provider>/`) implements the same shape:

- Token retrieval with automatic refresh when the stored token is within five minutes of expiry.
- A full-sync routine that paginates through the provider's API for each object type (deals, contacts, companies, activities, notes, tasks, stage history) and upserts into the local schema.
- Provider-specific quirks are isolated to their own module — for example, Pipedrive's `api_domain` is normalized by stripping the `https://` prefix before being stored as `instanceUrl`, and external owner IDs from Salesforce or Pipedrive are stored as `null` on `ownerId` rather than mapped to a local `User`, since they do not correspond to platform accounts.

Sync is triggered three ways:

1. Immediately after a successful OAuth callback (fire-and-forget, so the user is redirected without waiting on the full sync).
2. On a schedule, via a BullMQ repeatable job per tenant, re-registered on process startup for every active integration.
3. On demand, via an authenticated `POST /{provider}/sync` endpoint.

### AI query layer

`src/ai/query.ts` implements two entry points: a single-shot query (`runQuery`) and a multi-turn chat query (`runChatQuery`, backed by persisted `Conversation`/`ChatMessage` records). Both share the same building blocks:

- **Context assembly** — the most recent contacts, companies, deals, activities, and notes for the tenant are pulled from Postgres and flattened into a compact text block that is injected into the system prompt. This keeps the model grounded in real, current data rather than relying on training knowledge.
- **Intent classification** — a keyword heuristic (`why`, `analyze`, `compare`, `trend`, `risk`, and similar terms) tags a prompt as `simple` or `analysis`.
- **Model routing** — `analysis` intents are answered with the larger model (`gpt-4o`); everything else uses the smaller, cheaper model (`gpt-4o-mini`), trading latency and cost against depth of reasoning.
- **Per-user memory** — after each chat turn, a background call summarizes the interaction into a persistent `UserContext.summary` (capped at roughly 400 characters), which is fed back into future prompts so the assistant retains lightweight context about a user's focus areas across sessions.
- **Caching** — single-shot queries are cached in-process for ten minutes, keyed on tenant and normalized prompt text, to avoid redundant model calls for repeated questions.
- **Logging** — every query writes a `QueryLog` row (intent, model used, token counts, latency, cache hit, and later a thumbs up/down `feedback` value), which is the basis for evaluating answer quality over time.

### Data health scoring

`src/crm/health.ts` computes a 0–100 completeness score per tenant from five weighted signals: the proportion of deals with a value set, deals with an assigned owner, contacts with an email address, contacts with activity in the last 30 days, and companies with an industry set. The result is cached on `TenantSettings.dataHealthScore` and returned alongside targeted recommendations (for example, prompting the user to backfill deal values once that signal drops below a threshold).

### Authentication

Supabase Auth issues bearer tokens on login; `requireAuth` middleware (`src/middleware/auth.ts`) verifies the token against Supabase on every protected request and resolves it to a local `User` row scoped to a `tenantId`, which every downstream query then filters on. Registration provisions a new `Tenant` and an `admin` user in the same transaction; subsequent users are added via an invite flow that creates a Supabase user and sends an email through Supabase's built-in invite mechanism.

## Database Schema

```mermaid
erDiagram
    TENANT ||--o{ USER : has
    TENANT ||--o{ INTEGRATION : has
    TENANT ||--o{ COMPANY : has
    TENANT ||--o{ CONTACT : has
    TENANT ||--o{ DEAL : has
    TENANT ||--|| TENANT_SETTINGS : has

    COMPANY ||--o{ CONTACT : employs
    COMPANY ||--o{ DEAL : has

    DEAL ||--o{ DEAL_CONTACT : links
    CONTACT ||--o{ DEAL_CONTACT : links
    DEAL ||--o{ STAGE_HISTORY : tracks

    DEAL ||--o{ ACTIVITY : has
    CONTACT ||--o{ ACTIVITY : has
    DEAL ||--o{ NOTE : has
    CONTACT ||--o{ NOTE : has
    DEAL ||--o{ TASK : has
    CONTACT ||--o{ TASK : has
    DEAL ||--o{ EMAIL_EVENT : has
    CONTACT ||--o{ EMAIL_EVENT : has

    USER ||--o{ DEAL : owns
    USER ||--o{ TASK : owns

    TENANT ||--o{ CONVERSATION : has
    CONVERSATION ||--o{ CHAT_MESSAGE : contains
    TENANT ||--o{ USER_CONTEXT : has
```

Key structural rules:

- Every CRM-sourced model has `@@unique([tenantId, crmSource, crmId])`, which is what makes repeated syncs idempotent.
- Soft deletion (`isDeleted` / `deletedAt`) is used on user-facing records instead of hard deletes, so historical reporting stays intact and deletions are reversible through the restore endpoints.
- `ownerId` on `Deal`, `Task`, `Activity`, and `Note` is nullable specifically to accommodate CRM providers (Salesforce, Pipedrive) whose owner identifiers do not map onto local `User` accounts.

## Project Structure

```
src/
  api/
    auth.ts          CRM OAuth flows, AI query/chat endpoints, health score, calendar, CRM CRUD
    users.ts         Registration, login, invites, org membership
  crm/
    hubspot/sync.ts       HubSpot OAuth token refresh + full object sync
    pipedrive/sync.ts     Pipedrive OAuth token refresh + full object sync
    salesforce/sync.ts    Salesforce OAuth (PKCE) + full object sync
    google/calendar.ts    Google Calendar OAuth, event sync, reschedule
    health.ts              Data completeness scoring
  ai/
    query.ts          Natural-language query layer: context building, intent
                       classification, model routing, caching, logging
  db/
    prisma.ts         Prisma client singleton
  jobs/
    syncQueue.ts       BullMQ queue, worker, and per-tenant schedulers
  middleware/
    auth.ts            Bearer token verification against Supabase
  lib/
    supabase.ts        Supabase client (service role)
  types/
    express.d.ts        Request augmentation for req.user
  index.ts             Express app entry point, static assets, waitlist endpoint
  public/
    index.html          Landing page
    app.html / app.js    Dashboard (single-page application)
    app.css              Dashboard styles
prisma/
  schema.prisma        Canonical database schema
```

## API Reference

All routes below are mounted under both `/auth` and `/crm` (the router is shared between the two prefixes). Endpoints marked **auth** require a valid Supabase bearer token.

| Method | Path | Description |
|---|---|---|
| GET | `/auth/hubspot` | Start HubSpot OAuth flow |
| GET | `/auth/hubspot/callback` | HubSpot OAuth callback, stores tokens, triggers initial sync |
| POST | `/auth/hubspot/sync` | Manually trigger a HubSpot full sync |
| GET | `/auth/pipedrive` | Start Pipedrive OAuth flow |
| GET | `/auth/pipedrive/callback` | Pipedrive OAuth callback |
| POST | `/auth/pipedrive/sync` | Manually trigger a Pipedrive full sync |
| GET | `/auth/salesforce` | Start Salesforce OAuth flow (PKCE) |
| GET | `/auth/salesforce/callback` | Salesforce OAuth callback |
| POST | `/auth/salesforce/sync` | Manually trigger a Salesforce full sync |
| GET | `/auth/google` | Start Google OAuth flow (Calendar scope) |
| GET | `/auth/google/callback` | Google OAuth callback |
| POST | `/auth/google/sync` | Manually trigger a calendar sync |
| GET | `/auth/calendar/upcoming` | **auth** — upcoming meetings |
| POST | `/auth/calendar/reschedule` | **auth** — preview or send a reschedule request |
| POST | `/auth/query` | **auth** — single-shot natural-language query |
| POST | `/auth/feedback` | Record thumbs up/down on a query |
| GET / POST / DELETE | `/auth/chat/conversations[/:id]` | **auth** — conversation CRUD |
| POST | `/auth/chat/message` | **auth** — send a chat message, get a grounded answer |
| GET | `/auth/health-score` | **auth** — data completeness score and recommendations |
| GET / POST / PUT / DELETE | `/crm/contacts[/:id]` | **auth** — contact CRUD, soft delete, restore |
| GET / POST / PUT / DELETE | `/crm/companies[/:id]` | **auth** — company CRUD, soft delete, restore |
| GET / POST / PUT / DELETE | `/crm/deals[/:id]` | **auth** — deal CRUD, soft delete |
| GET | `/crm/deals/:dealId` | **auth** — deal detail with contacts, activities, notes, stage history |
| GET / POST / PUT / PATCH / DELETE | `/crm/tasks[/:id]` | **auth** — task CRUD, status updates |
| GET / POST / PUT / DELETE | `/crm/activities[/:id]` | **auth** — activity CRUD |
| GET / POST / PUT / DELETE | `/crm/notes[/:id]` | **auth** — note CRUD |
| GET | `/crm/notes-all` | **auth** — notes across all deals/contacts |
| GET | `/crm/email-events` | **auth** — synced email engagement events |
| POST | `/users/register` | Create a new organization and admin user |
| POST | `/users/login` | Authenticate and receive a session token |
| POST | `/users/invite` | **auth**, admin only — invite a teammate |
| DELETE | `/users/:userId` | **auth**, admin only — remove a teammate |
| GET | `/users/org/users` | **auth** — list teammates in the caller's organization |
| GET | `/users/me` | **auth** — current user profile |
| POST | `/users/set-password` | Set password after accepting an invite |
| GET | `/users/me-by-token` | Resolve a Supabase token to a local user |
| POST | `/waitlist` | Public landing-page email capture |
| GET | `/health` | Liveness check |

## Local Development

Requirements: Node.js 20+, a PostgreSQL database (Supabase or otherwise), and Redis.

```bash
npm install

npx prisma generate
npx prisma migrate deploy   # or `npx prisma db push` against a fresh database

npm run dev                 # tsx watch, serves on PORT (default 3000)
```

Local Redis can be started with:

```bash
docker run -p 6379:6379 -d redis
```

Build and run the production bundle:

```bash
npm run build   # prisma generate + tsc
npm start       # node dist/index.js
```

## Environment Variables

| Variable | Required for | Notes |
|---|---|---|
| `NODE_ENV` | Runtime | `development` disables `.env` loading guard in production |
| `PORT` | Runtime | Defaults to `3000` |
| `DATABASE_URL` | Database | Prisma connection string (pooled) |
| `DIRECT_URL` | Database | Prisma direct connection string, used for migrations |
| `SUPABASE_URL` | Auth | Supabase project URL |
| `SUPABASE_ANON_KEY` | Auth (client-side flows) | Supabase anon key |
| `SUPABASE_SERVICE_KEY` | Auth | Service-role key, used server-side for user management |
| `HUBSPOT_CLIENT_ID` / `HUBSPOT_CLIENT_SECRET` / `HUBSPOT_REDIRECT_URI` | HubSpot integration | OAuth app credentials |
| `PIPEDRIVE_CLIENT_ID` / `PIPEDRIVE_CLIENT_SECRET` / `PIPEDRIVE_REDIRECT_URI` | Pipedrive integration | OAuth app credentials |
| `SALESFORCE_CLIENT_ID` / `SALESFORCE_CLIENT_SECRET` / `SALESFORCE_REDIRECT_URI` | Salesforce integration | Connected app credentials (PKCE flow) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REDIRECT_URI` | Google Calendar integration | OAuth client credentials |
| `OPENAI_API_KEY` | AI query layer | Used for all chat completions (`gpt-4o` / `gpt-4o-mini`) |
| `ANTHROPIC_API_KEY` | AI query layer | Reserved for a planned migration off OpenAI; not yet wired into `src/ai/query.ts` |
| `RESEND_API_KEY` | Email | Transactional email (invites, digests) |
| `REDIS_URL` | Background jobs | BullMQ connection; defaults to `redis://localhost:6379` if unset |

Copy `.env.example` to `.env` and fill in the values above for local development.

## Deployment

The project is configured for Railway (`railway.json`): Nixpacks builds the project with `npm run build`, and the process is started with `npm run start`. Any platform capable of running a long-lived Node.js process plus a managed Postgres and Redis instance will work equally well, since there is no Railway-specific code in the application itself — only in the build/deploy configuration.

Deployment checklist:

1. Provision Postgres and Redis.
2. Set all environment variables listed above on the hosting platform.
3. Run `npx prisma migrate deploy` against the production database as part of the release step.
4. Register the production redirect URIs (`HUBSPOT_REDIRECT_URI`, `PIPEDRIVE_REDIRECT_URI`, `SALESFORCE_REDIRECT_URI`, `GOOGLE_REDIRECT_URI`) with each provider's OAuth app configuration.
5. Start the process; on boot, `startScheduledSyncs()` re-registers the recurring BullMQ sync job for every tenant with an active integration.
