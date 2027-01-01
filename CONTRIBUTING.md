# Contributing

Thanks for helping out!

- **Scope:** please read the README's FAQ first. DMs, anonymous replies, multiple confession channels, stats and telemetry are intentionally out of scope.
- **Setup:** `npm install`, then `npm run typecheck && npm test`. Use Node 22.
- **Privacy first:** never log confession text or author IDs. Never render user content without the `html` template, which auto-escapes. Never put user input through `raw()`.
- **Authorization:** every moderator action (reveal, block, approve, reject, delete) must call the authorization check in code, in both the bot and the web paths.
- **Database:** add a new entry to `MIGRATIONS` in `src/db/index.ts`. Never edit a released migration.
- **Tests:** add or update focused vitest tests for behavior changes.
- **Commits and PRs:** keep them small and descriptive. CI must pass.

By contributing, you agree that your contributions are licensed under the AGPL-3.0.

For security issues, please open a private security advisory on GitHub instead of a public issue.
