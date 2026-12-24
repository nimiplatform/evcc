# evcc — Native Solar & EV Charging Companion

Connect directly to your own self-hosted **evcc** Home Energy Management System (`http://<host>:7070/api/state`, `/api/loadpoints/*`, `/api/sessions`, `/api/tariff/*`, including `evcc --demo`) to monitor live rooftop PV, grid import/export, home battery, wallbox loadpoints, dynamic tariffs, and real charging sessions, and consult the read-only **AI Tariff & Charging Plan Advisor**.

## What you can do today

- **Connect Directly to Your Self-Hosted evcc Daemon**: Connect over LAN or loopback without browser CORS/mixed-content failures. Read-only telemetry works immediately against standard LAN or `evcc --demo` instances; optional API key (`Authorization: Bearer`) or admin login (`POST /api/auth/login` -> main-process `auth` cookie) is stored encrypted via Electron `safeStorage`.
- **Live PV, Grid, Battery & Loadpoint Telemetry**: Poll `/api/state`, `/api/tariff/grid`, `/api/tariff/feedin`, `/api/tariff/co2`, and `/api/sessions` for live real-time power flows, vehicle SoC, active loadpoint modes, dynamic tariff forecasts, and charging history (with CSV export of real fetched sessions).
- **Fail-Closed Hardware Safety Policy**: The companion boots in **Read-Only Telemetry Mode** (`hardwareControlUnlocked = false`). All live charger and inverter mutations (`POST /api/loadpoints/:id/mode/*`, `mincurrent`, `maxcurrent`, `limitsoc`, `phases`, `/api/vehicles/:name/minsoc/*`, `/api/batterymode/*`) are unconditionally blocked with HTTP `403` by the Electron main-process proxy unless you explicitly unlock hardware control and confirm each change. System shutdown, database reset/restore, and config overwrites are permanently blocked.
- **Read-Only AI Tariff & Charging Plan Advisor**: Invoke Nimi's `energy_optimizer` text slot on demand to analyze live PV surplus, upcoming grid tariffs, and charging session efficiency. The AI advisor is strictly read-only and never sends hardware commands.

## Companion scope vs. full upstream server

- This app is a **lightweight native OpenAPI 3.1 companion**, not an embedded Go `evcc` hardware daemon. Modbus/OCPP/EEBUS/SunSpec/MQTT device drivers, hardware setup YAML, and 24/7 wallbox supervision remain hosted on your `evcc` server.
- Zero synthetic sinusoidal PV curves or fake charging sessions are fabricated on startup.

## Setup and sign-in

- No Nimi sign-in is required to monitor your self-hosted `evcc` server.
- Connecting to Nimi PC is requested only on demand when invoking the **AI Tariff & Charging Plan Advisor** (`energy_optimizer` text slot).

## Data, credentials, and privacy

- **Credential Protection**: Optional `evcc` API keys or admin session JWTs are encrypted via Electron `safeStorage` (`evcc-companion/connection.json`, atomic `0600` writes) and injected solely by the origin-allowlisted main-process proxy. Admin passwords are never persisted.
- **Revocation & Session Isolation**: Hardware control automatically re-locks and in-flight polling/AI streams abort immediately on disconnect, Nimi sign-out, access revocation (`snapshot.revoked`), or account switch (`view.viewKey` change).

## Limits and help

- Dangerous administrative endpoints (`/api/system/shutdown`, `/api/db/reset`, `/api/db/restore`, `/api/config/*`, `/api/auth/password`) are unconditionally blocked by the companion proxy.
- Adapted under the MIT License from [evcc](https://github.com/evcc-io/evcc). Report Nimi companion issues on the [Nimi issue tracker](https://github.com/nimiplatform/nimi/issues).
