import { describe, expect, it } from 'vitest';
import { createStarterWorkspace } from '../../evcc/starterData';
import {
  buildSolarAuditMessages,
  buildTripPlanMessages,
  parseAiChargePlan,
  parseSolarAudit,
} from '../strategist';

describe('AI Solar & EV Charge Strategist prompt builders and JSON parsers', () => {
  it('builds grounded trip plan messages containing live telemetry and vehicle context', () => {
    const ws = createStarterWorkspace();
    const lp = ws.loadpoints[0]!;
    const messages = buildTripPlanMessages(
      ws,
      lp,
      'Need 85% by 07:30 tomorrow for 260 km highway drive under €0.14/kWh',
    );

    expect(messages).toHaveLength(2);
    expect(messages[0]!.role).toBe('system');
    expect(messages[1]!.text).toContain('Polestar 2 Long Range');
    expect(messages[1]!.text).toContain('260 km highway drive');
    expect(messages[1]!.text).toContain('cheapestTariffHours');
  });

  it('parses fenced JSON charge plan, normalizes mode aliases, and clamps target SoC', () => {
    const ws = createStarterWorkspace();
    const lp = ws.loadpoints[0]!;
    const raw = [
      'Here is your optimal solar + night tariff plan:',
      '```json',
      JSON.stringify({
        mode: 'Min+PV',
        targetSocPct: 85,
        departureTime: '7:30',
        maxGridPrice: 0.14,
        estimatedCost: 2.35,
        estimatedSolarSharePct: 64,
        rationale: 'Combines afternoon PV surplus with €0.09–0.10 night wind slots.',
        scheduleTips: ['Charge PV 12:00–15:00', 'Top off 02:00–04:00'],
      }),
      '```',
    ].join('\n');

    const parsed = parseAiChargePlan(raw, lp, '2026-04-18T12:00:00Z');
    expect(parsed).not.toBeNull();
    expect(parsed?.mode).toBe('minpv');
    expect(parsed?.targetSocPct).toBe(85);
    expect(parsed?.departureTime).toBe('07:30');
    expect(parsed?.maxGridPrice).toBe(0.14);
    expect(parsed?.estimatedCost).toBe(2.35);
    expect(parsed?.estimatedSolarSharePct).toBe(64);
    expect(parsed?.scheduleTips).toHaveLength(2);
  });

  it('clamps extreme SoC values and returns null on non-JSON responses', () => {
    const ws = createStarterWorkspace();
    const lp = ws.loadpoints[0]!;

    const clamped = parseAiChargePlan(
      '{"mode":"fast","targetSocPct":120,"departureTime":"06:15","maxGridPrice":0.22}',
      lp,
    );
    expect(clamped?.mode).toBe('now');
    expect(clamped?.targetSocPct).toBe(100);

    expect(parseAiChargePlan('Just plug in overnight without JSON.', lp)).toBeNull();
  });

  it('builds and parses Monthly Energy & Solar Self-Consumption Audit JSON', () => {
    const ws = createStarterWorkspace();
    const messages = buildSolarAuditMessages(ws, 'How can I raise solar share above 85%?');
    expect(messages[1]!.text).toContain('ledgerSummary');
    expect(messages[1]!.text).toContain('raise solar share above 85%');

    const audit = parseSolarAudit(
      '```json\n{"score":88,"headline":"High daytime PV utilization","findings":["69% weighted solar share"],"recommendations":[{"title":"Replace evening Fast runs","impact":"Save €14/mo","detail":"Use Min+PV with €0.14 cap"}],"suggestedMode":"pv","suggestedMaxGridPrice":0.14}\n```',
    );
    expect(audit).not.toBeNull();
    expect(audit?.score).toBe(88);
    expect(audit?.suggestedMode).toBe('pv');
    expect(audit?.recommendations).toHaveLength(1);
  });
});
