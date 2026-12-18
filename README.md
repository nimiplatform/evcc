# evcc (Nimi Adaptation)

Local-first solar EV charging & home energy management studio adapted for Nimi (`managed-web` + `web`).

- **Upstream**: [evcc-io/evcc](https://github.com/evcc-io/evcc)
- **Baseline commit**: `a3d17fb`
- **License**: MIT (preserved in `LICENSE`)
- **Nimi App ID**: `io.github.nimiplatform.evcc`
- **Local dev port**: `4482`

## Development Commands

```bash
pnpm install
pnpm run sync
pnpm run dev:web-renderer
pnpm run typecheck
pnpm run test:app
pnpm run build
pnpm run build:web
pnpm exec nimi-app check --json
pnpm exec nimi-app pack --target desktop-universal --json
```
