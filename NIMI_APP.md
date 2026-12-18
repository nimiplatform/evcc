# evcc

Manage solar-surplus EV charging, home battery flow, dynamic grid tariffs, and charging session CO2 savings in a crisp, local-first home energy studio.

## What you can do today

- **Explore Live Home Energy Flow immediately**: Open straight into an animated Home Energy Flow diagram tracking Solar PV rooftop generation, Home Battery State of Charge and charge/discharge kW, Home Load, two EV wallbox loadpoints (Polestar 2 Long Range and VW ID.4 Pro), and Utility Grid import/export with exact power-balance conservation.
- **Simulate surplus-PV physics offline**: Drag the interactive Time of Day, Cloud Cover, Home Load, and Battery SoC sliders—or switch one-click weather and tariff presets—to see real-time 1P/3P phase switching and surplus solar charging across `Off`, `PV`, `Min+PV`, and `Fast` modes, complete with target SoC (`50%–100%`), departure times, current amps, and live estimated completion times.
- **Optimize 24-hour dynamic tariffs and solar forecasts**: Switch to the Tariff Planner to inspect a 24-hour solar production curve overlaid on dynamic hourly grid prices (`€/kWh` or `$/kWh`). The built-in exact lowest-cost solver highlights optimal charging slots before your departure time, calculates savings against immediate peak charging, and applies your target SoC and price cap to the active loadpoint.
- **Track charging sessions and CO2 savings**: Open the Sessions ledger to inspect logged kWh charged, solar share percentage, grid spend, savings versus public DC fast chargers, and kilograms of CO2 avoided. Log live sessions, export CSV spreadsheets, or export and restore full workspace JSON backups.
- **Use Nimi AI on demand**: Open the **AI Strategist** drawer (`energy_optimizer` text model slot) to:
  - Describe an upcoming trip or price constraint in plain language and generate a structured charging schedule (mode, target SoC, departure time, and max grid price cap) ready to apply to your active loadpoint in one click.
  - Run a Monthly Energy & Solar Self-Consumption Audit across your logged charging sessions and home battery settings for actionable optimization tips.
- **Share home energy telemetry across Nimi Apps**: While connected to Nimi PC, evcc exposes read-only local integration operations (`io.github.nimiplatform.evcc.energy.v1`: `energy.get_snapshot` and `energy.list_sessions`) so permitted companion Nimi Apps can read your live energy flow snapshot and charging session history.

## Setup and sign-in

- No sign-in, external server, Modbus/MQTT hardware gateway, or Nimi PC connection is required to simulate solar flows, adjust wallbox charge modes, solve 24-hour dynamic tariff plans, manage charging sessions, or export/import backups.
- Connecting to Nimi PC is requested only on demand when you generate an AI Charge Plan or Solar Audit inside the **AI Strategist** drawer (`energy_optimizer` slot), or when companion apps query evcc through Nimi Home Integrations. AI models are configured in Nimi Center.

## Data and storage

- All simulator parameters, wallbox loadpoint targets, 24-hour tariff curves, charging sessions, currency, and theme preferences are persisted locally in browser `localStorage` so your energy workspace works completely offline.
- No third-party accounts, cloud telemetry, or external publisher network calls are used.
- When you run the on-demand **AI Strategist**, only your active loadpoint telemetry, 24-hour forecast summary, recent session metrics, and prompt are sent to the model you selected in Nimi Runtime.

## Limits and help

- This local-first studio models home solar, battery, and 1P/3P EV wallbox physics for planning, tariff optimization, and session tracking; it does not directly control physical Modbus/OCPP chargers over local LAN sockets.
- AI-generated charging schedules and self-consumption audits are advisory; review the proposed mode, target SoC, departure time, and grid price cap before applying.
- Adapted from the MIT-licensed [evcc](https://github.com/evcc-io/evcc) project by evcc.io (`andig`, `naltatis`, `premultiply`) and contributors. Report Nimi adaptation issues at [nimiplatform/evcc](https://github.com/nimiplatform/evcc/issues).
