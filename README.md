# Cortex

Cortex is a mobile brain-training game built with Expo, React Native and Supabase. It combines short arithmetic, logic and memory tasks with practice sessions, competitive game screens, daily challenges and progression.

## Explore the game

| Category | Modes |
| --- | --- |
| Arithmetic | Sprint and Fast & First |
| Logic and puzzles | Mini Sudoku, Cross Math, KenKen and Math Maze |
| Memory | Mind Snap and Flash Anzan |
| Mixed ability | Ability Duels |

The app includes an arena interface, daily activities, profile/progression screens, leaderboard and friend flows. Some competitive paths use Supabase matchmaking; others fall back to simulated AI opponents and local question generation.

## Get started

Use a Node.js version supported by the Expo SDK in [package.json](package.json), and npm.

```sh
npm ci
```

For the connected account and matchmaking paths, create a local `.env` with the public values for your own Supabase project:

```env
EXPO_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=your-anon-key
```

Never set a service role key in an Expo public environment variable. Configure the backend against an isolated development project using the versioned SQL migrations in [supabase/migrations/](supabase/migrations/) and the edge functions in [supabase/functions/](supabase/functions/). Review the migration and access policies before any deployment.

Then start Expo:

```sh
npm start
# or for browser development:
npm run web
```

Use the Expo development tooling appropriate for your device and SDK.

## Application structure

- [app/](app/): Expo Router authentication, onboarding, tab and game screens.
- [src/components/](src/components/): reusable controls, timer and game presentation.
- [src/logic/](src/logic/): procedural puzzles, rank and scoring functions.
- [src/store/](src/store/): Zustand battle, user and friend state.
- [supabase/](supabase/): schema migrations, match and question functions.
- [lib/](lib/): authentication, network handling, notifications and telemetry.

## Verify a change

```sh
npm run typecheck
```

The existing [generator tests](src/__tests__/generators.test.ts) and [scoring tests](src/__tests__/scoring.test.ts) contain exported test functions; running them automatically and adding two-client matchmaking tests remain future work.

## Current status and limitations

- Cortex is a developing prototype, not a clinically validated cognitive training tool.
- Live competition, synchronized questions, offline AI, reconnect behavior and server-authoritative scoring need additional two-player integration validation.
- Do not claim production-ready ranked integrity or app-store approval until verified.
- The [matchmaking allocation issue](https://github.com/Afnan-0206/Cortex/issues/1) tracks the next reliability step.

Released under the [MIT License](LICENSE).
