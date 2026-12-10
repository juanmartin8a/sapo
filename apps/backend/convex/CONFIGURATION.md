# Backend configuration

Use environment variables for secrets, deployment identity, and a small set of operational overrides. Keep product rules, retry policies, retention, and safety limits in code.

## Optional operational overrides

| Variable | Default | Allowed values | Purpose |
| --- | --- | --- | --- |
| `REVENUECAT_ON_DEMAND_SYNC_AFTER_MS` | `28800000` (8 hours) | Integers `0`–`86400000` | Subscription cache freshness; `0` always syncs on demand. |
| `REVENUECAT_RECONCILIATION_BATCH_LIMIT` | `10` | Integers `1`–`50` | Maximum due expired subscriptions fanned out per 5-minute cron run. |
| `EMAIL_TEST_MODE` | `false` | `true` or `false` | Explicitly enable Resend test mode for development. |
| `SAPO_EXTENSION_ORIGINS` | unset | Comma-separated `chrome-extension://<id>` origins | Allowlisted Chrome extension origins for `/sapopinguino` and `/sapopinguino-translate`. |

## Required deployment identity & secrets

- **Auth:** `BETTER_AUTH_SECRET`, `CONVEX_SITE_URL`, `CLIENT_ORIGIN` (required for HTTP CORS; Better Auth falls back to `https://sapo.surf`), `DELETE_ACCOUNT_CALLBACK_URL` (defaults to `https://sapo.surf/delete-account`), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and (for Apple Sign-In) `APPLE_CLIENT_ID`, `APPLE_APP_BUNDLE_IDENTIFIER` (required for native iOS), `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`.
- **Demo access (optional):** `DEMO_ACCESS_EMAIL`, `DEMO_ACCESS_USER_ID`, `DEMO_ACCESS_CODE` (see [DEMO_ACCESS.md](DEMO_ACCESS.md)).
- **Email:** `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`. Register `https://<deployment>.convex.site/webhooks/resend`.
- **RevenueCat:**
  - `REVENUECAT_WEBHOOK_ENVIRONMENT`: `SANDBOX` (dev) or `PRODUCTION` (prod). In `PRODUCTION`, sandbox subscriptions are accepted only for `DEMO_ACCESS_USER_ID`.
  - `REVENUECAT_PROJECT_ID`, `REVENUECAT_POLYGLOT_ENTITLEMENT_ID` (`entl...`), `REVENUECAT_CI_SUBSCRIPTIONS_R_API_KEY`, `REVENUECAT_CI_CUSTOMERS_RW_API_KEY`.
  - Webhook auth: set `REVENUECAT_WEBHOOK_AUTH_SECRET` and/or `REVENUECAT_WEBHOOK_SIGNING_SECRET` (HMAC-SHA256 via `X-RevenueCat-Webhook-Signature`). Register `https://<deployment>.convex.site/webhooks/revenuecat`.
- **Cloudflare AI:** `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_AI_GATEWAY_ID`, `CLOUDFLARE_API_TOKEN` (see [prompts/README.md](prompts/README.md)). Gateway requests send `cf-aig-collect-log-payload: false` so prompt/response bodies are not stored in gateway logs.

## Architecture & observability

- Uses standard official Convex components: `@convex-dev/better-auth`, `@convex-dev/resend`, `@convex-dev/rate-limiter`, and `@convex-dev/workpool`.
- Subscription, quota, reservation, webhook, and user-deletion tables live in root `convex/schema.ts`.
- Production errors and alerting use Convex Dashboard logs/insights and native Exception Reporting (e.g., Sentry) instead of a custom alerts component; `OPERATIONAL_ALERT_EMAIL` is no longer used.
- Retention schedule: `usage_reservations` purged after **24 hours**, `quota_periods` (frozen or closed) purged **60 days after period end**, terminal `webhook_events` purged after **90 days**, expired Better Auth `session`/`verification` records and stale `rateLimit` entries (**24 hours**) purged daily, and Resend emails purged after **7 days** (finalized) / **28 days** (abandoned).
