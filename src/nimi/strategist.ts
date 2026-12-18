import type { NimiLocalAppTextMessage } from '@nimiplatform/sdk/app';
import { summarizeChargingSessions } from '../evcc/analytics';
import { getCurrencySymbol, parseClockToHour, solveOptimalChargingPlan } from '../evcc/optimizer';
import {
  clamp,
  computeEnergyFlow,
  formatHourToClock,
  getLoadpointElectricalLimits,
  roundTo,
} from '../evcc/physics';
import type {
  AiChargePlanProposal,
  AiSolarAuditReport,
  ChargeMode,
  EvccWorkspace,
  LoadpointState,
} from '../evcc/types';

export const SAMPLE_TRIP_PROMPT =
  'Need 85% battery by 07:30 tomorrow for a 260 km highway drive; prefer solar + cheapest night tariff under €0.14/kWh';

export const SAMPLE_AUDIT_PROMPT =
  'Audit my logged charging sessions, solar self-consumption share, and home battery reserve to minimize evening peak grid imports.';

function extractJsonObject(rawText: string): Record<string, unknown> | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  const candidates: string[] = [];
  const fencedMatches = [...trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  for (const match of fencedMatches) {
    if (match[1]?.trim()) candidates.push(match[1].trim());
  }
  candidates.push(trimmed);

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

function normalizeMode(raw: unknown, fallback: ChargeMode = 'minpv'): ChargeMode {
  if (typeof raw !== 'string') return fallback;
  const normalized = raw.trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (normalized === 'off' || normalized === 'stop' || normalized === 'disabled') return 'off';
  if (normalized === 'pv' || normalized === 'solar' || normalized === 'pvonly') return 'pv';
  if (
    normalized === 'minpv' ||
    normalized === 'min+pv' ||
    normalized === 'minandpv' ||
    normalized === 'smart' ||
    normalized === 'ecopv'
  ) {
    return 'minpv';
  }
  if (normalized === 'now' || normalized === 'fast' || normalized === 'boost') return 'now';
  return fallback;
}

function normalizeClock(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const match = /(\d{1,2}):(\d{2})/.exec(raw.trim());
  if (!match) return fallback;
  const hh = Number.parseInt(match[1]!, 10);
  const mm = Number.parseInt(match[2]!, 10);
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return fallback;
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function parseFiniteNumber(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/[^0-9.-]/g, '');
    const parsed = Number.parseFloat(cleaned);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/**
 * Builds grounded prompt messages for the Trip & Tariff Charge Plan Builder.
 */
export function buildTripPlanMessages(
  workspace: EvccWorkspace,
  activeLoadpoint: LoadpointState,
  userPrompt: string,
): readonly NimiLocalAppTextMessage[] {
  const flow = computeEnergyFlow(workspace);
  const limits = getLoadpointElectricalLimits(activeLoadpoint);
  const sym = getCurrencySymbol(workspace.currency);
  const neededKwh = roundTo(
    (Math.max(0, activeLoadpoint.targetSocPct - activeLoadpoint.currentSocPct) / 100) *
      activeLoadpoint.batteryCapacityKwh,
    1,
  );
  const baselinePlan = solveOptimalChargingPlan({
    forecast: workspace.hourlyForecast,
    neededKwh: Math.max(neededKwh, 15),
    maxChargeKw: limits.maxChargeKw,
    currentHour: Math.floor(workspace.simulator.hourOfDay),
    departureHour: parseClockToHour(activeLoadpoint.departureTime, 7),
    maxGridPrice: activeLoadpoint.maxGridPrice,
  });

  const cheapestHours = [...workspace.hourlyForecast]
    .sort((a, b) => a.gridPrice - b.gridPrice)
    .slice(0, 6)
    .map((h) => `${h.label}=${sym}${h.gridPrice.toFixed(2)}/kWh`);

  const peakSolarHours = [...workspace.hourlyForecast]
    .sort((a, b) => b.solarKw - a.solarKw)
    .slice(0, 5)
    .map((h) => `${h.label}=${h.solarKw.toFixed(1)}kW`);

  const contextJson = {
    site: workspace.siteTitle,
    currency: workspace.currency,
    currentClock: formatHourToClock(workspace.simulator.hourOfDay),
    liveTelemetry: {
      pvProductionKw: flow.pvProductionKw,
      homeLoadKw: flow.homeLoadKw,
      batterySocPct: workspace.simulator.batterySocPct,
      gridPowerKw: flow.gridPowerKw,
      currentTariff: flow.currentTariffPrice,
    },
    activeLoadpoint: {
      id: activeLoadpoint.id,
      title: activeLoadpoint.title,
      vehicleName: activeLoadpoint.vehicleName,
      batteryCapacityKwh: activeLoadpoint.batteryCapacityKwh,
      currentSocPct: activeLoadpoint.currentSocPct,
      targetSocPct: activeLoadpoint.targetSocPct,
      mode: activeLoadpoint.mode,
      maxChargeKw: limits.maxChargeKw,
      departureTime: activeLoadpoint.departureTime,
      maxGridPrice: activeLoadpoint.maxGridPrice,
    },
    cheapestTariffHours: cheapestHours,
    peakSolarHours,
    solverBaseline: {
      estimatedCost: baselinePlan.totalCost,
      weightedSolarSharePct: baselinePlan.weightedSolarSharePct,
      savingsVsPeak: baselinePlan.estimatedSavings,
    },
  };

  const systemPrompt = [
    'You are the evcc AI Solar & EV Charge Strategist.',
    'Produce a practical, physics-grounded EV charging schedule tailored to the user’s trip constraint, active vehicle battery capacity, solar PV forecast, and dynamic hourly tariff.',
    'Choose one authentic evcc charge mode: "off", "pv" (pure solar surplus), "minpv" (solar surplus + off-peak minimum guarantee), or "now" (immediate fast charging).',
    'Respond with a brief summary followed by a ```json``` fenced block matching this exact schema:',
    '{',
    '  "mode": "pv" | "minpv" | "now" | "off",',
    '  "targetSocPct": 85,',
    '  "departureTime": "07:30",',
    '  "maxGridPrice": 0.14,',
    '  "estimatedCost": 2.45,',
    '  "estimatedSolarSharePct": 62,',
    '  "rationale": "Concise 2-sentence explanation of why this mode, target SoC, and tariff cap fit the trip.",',
    '  "scheduleTips": [',
    '    "Solar midday window 11:00–15:00 covers initial 16 kWh at zero grid spend",',
    '    "Night off-peak window 02:00–05:00 tops up remaining kWh under cap"',
    '  ]',
    '}',
    'Use targetSocPct between 50 and 100, departureTime in HH:MM 24h format, and positive numbers for maxGridPrice and estimatedCost.',
  ].join('\n');

  const promptText = userPrompt.trim() || SAMPLE_TRIP_PROMPT;

  return [
    { role: 'system', text: systemPrompt },
    {
      role: 'user',
      text: [
        `Trip / Charging Constraint: ${promptText}`,
        '',
        'Current evcc Telemetry & Tariff Context JSON:',
        JSON.stringify(contextJson, null, 2),
      ].join('\n'),
    },
  ];
}

/**
 * Parses a structured JSON charge plan proposal from AI output.
 * Returns null if no valid JSON object with plan parameters can be extracted.
 */
export function parseAiChargePlan(
  rawText: string,
  activeLoadpoint: LoadpointState,
  generatedAt: string = new Date().toISOString(),
): AiChargePlanProposal | null {
  const obj = extractJsonObject(rawText);
  if (!obj) return null;

  const rawSoc = parseFiniteNumber(obj.targetSocPct ?? obj.target_soc_pct ?? obj.targetSoc);
  const rawMaxPrice = parseFiniteNumber(obj.maxGridPrice ?? obj.max_grid_price ?? obj.priceCap);
  const hasMode = typeof obj.mode === 'string' && obj.mode.trim().length > 0;

  if (!hasMode && rawSoc === null && rawMaxPrice === null) {
    return null;
  }

  const mode = normalizeMode(obj.mode, activeLoadpoint.mode === 'off' ? 'minpv' : activeLoadpoint.mode);
  const targetSocPct =
    rawSoc !== null ? Math.round(clamp(rawSoc, 50, 100)) : activeLoadpoint.targetSocPct;
  const departureTime = normalizeClock(
    obj.departureTime ?? obj.departure_time,
    activeLoadpoint.departureTime,
  );
  const maxGridPrice =
    rawMaxPrice !== null && rawMaxPrice > 0
      ? roundTo(clamp(rawMaxPrice, 0.04, 1.5), 2)
      : activeLoadpoint.maxGridPrice;

  const parsedCost = parseFiniteNumber(obj.estimatedCost ?? obj.estimated_cost);
  const estimatedCost =
    parsedCost !== null && parsedCost >= 0 ? roundTo(parsedCost, 2) : 0;

  const parsedSolarShare = parseFiniteNumber(
    obj.estimatedSolarSharePct ?? obj.estimated_solar_share_pct ?? obj.solarSharePct,
  );
  const estimatedSolarSharePct =
    parsedSolarShare !== null ? Math.round(clamp(parsedSolarShare, 0, 100)) : 50;

  const rationale =
    typeof obj.rationale === 'string' && obj.rationale.trim()
      ? obj.rationale.trim()
      : rawText.replace(/```[\s\S]*?```/g, '').trim().slice(0, 320) ||
        'Optimized charging mode and grid price cap for your departure window.';

  const rawTips = Array.isArray(obj.scheduleTips ?? obj.schedule_tips)
    ? ((obj.scheduleTips ?? obj.schedule_tips) as unknown[])
    : [];
  const scheduleTips = rawTips
    .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
    .map((t) => t.trim())
    .slice(0, 5);

  const loadpointId =
    typeof obj.loadpointId === 'string' && obj.loadpointId.trim()
      ? obj.loadpointId.trim()
      : activeLoadpoint.id;

  return {
    loadpointId,
    mode,
    targetSocPct,
    departureTime,
    maxGridPrice,
    estimatedCost,
    estimatedSolarSharePct,
    rationale,
    scheduleTips,
    generatedAt,
    rawText,
  };
}

/**
 * Builds grounded prompt messages for the Monthly Energy & Solar Self-Consumption Audit.
 */
export function buildSolarAuditMessages(
  workspace: EvccWorkspace,
  userQuestion: string,
): readonly NimiLocalAppTextMessage[] {
  const summary = summarizeChargingSessions(workspace.sessions);
  const byMode: Record<string, { sessions: number; kwh: number }> = {};
  for (const s of workspace.sessions) {
    const bucket = byMode[s.mode] ?? { sessions: 0, kwh: 0 };
    bucket.sessions += 1;
    bucket.kwh = roundTo(bucket.kwh + s.energyKwh, 1);
    byMode[s.mode] = bucket;
  }

  const contextJson = {
    site: workspace.siteTitle,
    currency: workspace.currency,
    pvPeakKw: workspace.simulator.pvPeakKw,
    batteryCapacityKwh: workspace.simulator.batteryCapacityKwh,
    batteryReserveSocPct: workspace.simulator.batteryReserveSocPct,
    publicFastRate: workspace.publicFastRate,
    ledgerSummary: summary,
    modeBreakdown: byMode,
    recentSessions: workspace.sessions.slice(0, 8).map((s) => ({
      date: s.startedAt.slice(0, 10),
      vehicle: s.vehicleName,
      mode: s.mode,
      energyKwh: s.energyKwh,
      solarSharePct: s.solarSharePct,
      gridPrice: s.gridPricePerKwh,
      gridCost: s.gridCost,
      co2AvoidedKg: s.co2AvoidedKg,
    })),
  };

  const systemPrompt = [
    'You are the evcc Monthly Energy & Solar Self-Consumption Auditor.',
    'Analyze the user’s logged EV charging sessions, solar share percentage, tariff spend, and home battery configuration.',
    'Respond with a concise executive takeaway followed by a ```json``` fenced block matching this exact schema:',
    '{',
    '  "score": 84,',
    '  "headline": "Strong solar capture with room to shift evening fast charges",',
    '  "findings": ["Bullet finding 1 grounded in exact numbers", "Bullet finding 2"],',
    '  "recommendations": [',
    '    { "title": "Shift urgent evening top-ups to Min+PV + night cap", "impact": "Save ~€18/mo", "detail": "Concrete action" }',
    '  ],',
    '  "suggestedMode": "pv" | "minpv" | "now" | "off",',
    '  "suggestedMaxGridPrice": 0.14',
    '}',
  ].join('\n');

  return [
    { role: 'system', text: systemPrompt },
    {
      role: 'user',
      text: [
        `Audit Focus: ${userQuestion.trim() || SAMPLE_AUDIT_PROMPT}`,
        '',
        'Charging Ledger & HEMS Context JSON:',
        JSON.stringify(contextJson, null, 2),
      ].join('\n'),
    },
  ];
}

export function parseSolarAudit(
  rawText: string,
  generatedAt: string = new Date().toISOString(),
): AiSolarAuditReport | null {
  const obj = extractJsonObject(rawText);
  if (!obj) return null;

  const rawScore = parseFiniteNumber(obj.score);
  const headline = typeof obj.headline === 'string' ? obj.headline.trim() : '';
  const rawFindings = Array.isArray(obj.findings) ? obj.findings : [];
  const rawRecs = Array.isArray(obj.recommendations) ? obj.recommendations : [];

  if (rawScore === null && !headline && rawFindings.length === 0 && rawRecs.length === 0) {
    return null;
  }

  const score = rawScore !== null ? Math.round(clamp(rawScore, 0, 100)) : 78;
  const findings = rawFindings
    .filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
    .map((f) => f.trim())
    .slice(0, 6);

  const recommendations: { title: string; impact: string; detail: string }[] = [];
  for (const item of rawRecs) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const title = typeof rec.title === 'string' ? rec.title.trim() : '';
    if (!title) continue;
    const impact = typeof rec.impact === 'string' ? rec.impact.trim() : 'Optimization';
    const detail = typeof rec.detail === 'string' ? rec.detail.trim() : '';
    recommendations.push({ title, impact, detail });
  }

  const suggestedMode =
    typeof obj.suggestedMode === 'string' ? normalizeMode(obj.suggestedMode, 'pv') : undefined;
  const parsedCap = parseFiniteNumber(obj.suggestedMaxGridPrice);
  const suggestedMaxGridPrice =
    parsedCap !== null && parsedCap > 0 ? roundTo(clamp(parsedCap, 0.04, 1.5), 2) : undefined;

  return {
    score,
    headline: headline || 'Solar self-consumption & dynamic tariff audit complete',
    findings,
    recommendations: recommendations.slice(0, 5),
    suggestedMode,
    suggestedMaxGridPrice,
    generatedAt,
    rawText,
  };
}
