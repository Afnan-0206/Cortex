# Matchmaking integration checks

These tests start a disposable local PostgreSQL instance with synthetic UUIDs and apply all checked-in migrations. They never read a Supabase key or use a remote database.

Run from a scratch copy of the `supabase/` directory:

```sh
npm init -y
npm install --no-audit --no-fund embedded-postgres pg
node supabase/tests/matchmaking.integration.mjs
```

The script creates and removes its own temporary database and listens only on loopback. Use `MATCH_TEST_PORT` to avoid port conflicts. It exercises simultaneous polls, queue-time decay, same-set retry, allocation failure and rollback, privilege restriction, and expiry.

## Deployment considerations

Review staging/legacy active matches and direct queue writers before deploying. Migration 0011 and the rewritten find-match edge function must be released together: the old handler is not protected by the new allocator's advisory lock. The updated sprint client consumes the allocated question IDs rather than generating independent question sets. Abandoned queues expire after 30 seconds; sprint matches expire after 60 seconds. Old incomplete matches will not be returned as ready. The database checks do not exercise a signed-in Expo app, deployed Edge runtime, or the separate score/reward lifecycle.
