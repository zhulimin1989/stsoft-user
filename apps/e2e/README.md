# @ruidong/e2e — Playwright end-to-end tests

## What it covers

User API journeys chosen for regression payback, not coverage:

1. **health.api.spec.ts** — `/api/health/live` and `/api/health/ready`. Guards
   the ALB/Docker healthcheck path — a broken response shape takes instances
   out of rotation in prod.
2. **auth.api.spec.ts** — register → login → /me → logout. Verifies cookies,
   JWT issuance, and session invalidation all wire together over real HTTP.
Payment webhook security tests now live in `codesphere-billing`, because
billing owns payment callbacks after the service split.

## Running locally

```bash
# 1. In one shell: start pg + redis + api (see root README)
pnpm dev:api
# ensure DATABASE_URL points at a throwaway DB — these tests write data

# 2. In another shell
pnpm --filter @ruidong/e2e install-browsers   # first time only
pnpm --filter @ruidong/e2e test               # runs user API journeys
pnpm --filter @ruidong/e2e test:headed
pnpm --filter @ruidong/e2e report             # open the HTML report
```

Override base URLs via env:
- `E2E_API_URL` (default http://localhost:3000)
User web browser E2E lives at the repo root under `e2e/web` and is run with
`pnpm test:e2e:web`.

## CI

Run this suite after pg + redis are up, migrations are applied, and user API
is started in the background.

Failures upload `playwright-report/` + `test-results/` as artifacts with 14
day retention.

## Design notes

- **Serialized (`workers: 1`, `fullyParallel: false`)**: the tests write real
  rows into pg. Parallel runs would race. For larger E2E suites later,
  isolate by database schema per worker.
- **`x-e2e-test: 1` header**: allows future middleware to skip rate-limit,
  webhook signing, or outbound side effects for E2E traffic without polluting
  real-user logic. Not yet consumed by the API.
- **No Playwright `webServer` option**: the API boot is owned by CI (or
  `pnpm dev` locally), not Playwright. Mixing them makes flakiness harder
  to diagnose — separate concerns.
