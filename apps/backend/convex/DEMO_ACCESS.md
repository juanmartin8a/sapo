# Reviewer demo access

Demo access uses a reusable six-digit code and a normal Better Auth session. Google and Apple remain the public sign-in providers; email/password sign-in is disabled.

## Setup

1. Deploy the backend changes (`bun run convex:deploy`).
2. Set the server-side `DEMO_ACCESS_EMAIL` environment variable in Convex to the dedicated reviewer email address.
3. In the Convex dashboard, run the internal action `auth:provisionDemoUser` with `{}`. It creates an unverified `Demo Reviewer` user for `DEMO_ACCESS_EMAIL` and returns its Better Auth `userId`. It refuses to modify an existing account.
4. Set server-side Convex environment variables:
   - `DEMO_ACCESS_EMAIL`: the reviewer account email address.
   - `DEMO_ACCESS_USER_ID`: the exact `userId` returned by `auth:provisionDemoUser`.
   - `DEMO_ACCESS_CODE`: a randomly chosen 6-digit ASCII string (`^\d{6}$`). Never expose this in client bundles, source control, or logs.

The endpoint fails closed if any variable is missing, malformed, or mismatched. Rate limiting is enforced transactionally via `@convex-dev/rate-limiter` (5 attempts per 15 minutes globally on the shared passcode).

Removing `DEMO_ACCESS_CODE` stops new demo sign-ins. Removing `DEMO_ACCESS_USER_ID` revokes both the backend authorization exception for demo sessions and the production RevenueCat sandbox exception.
