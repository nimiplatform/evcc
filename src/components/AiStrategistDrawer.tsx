import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Loader2,
  Route,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import { formatMoney, getCurrencySymbol } from '../evcc/optimizer';
import { getChargeModeLabel } from '../evcc/physics';
import type {
  AiChargePlanProposal,
  AiSolarAuditReport,
  EvccWorkspace,
  LoadpointState,
} from '../evcc/types';
import { SLOT_ENERGY_OPTIMIZER, streamEnergyOptimizerTurn } from '../nimi/runtime';
import {
  buildSolarAuditMessages,
  buildTripPlanMessages,
  parseAiChargePlan,
  parseSolarAudit,
  SAMPLE_AUDIT_PROMPT,
  SAMPLE_TRIP_PROMPT,
} from '../nimi/strategist';

type StrategistMode = 'trip-plan' | 'solar-audit';

interface AiStrategistDrawerProps {
  readonly isOpen: boolean;
  readonly workspace: EvccWorkspace;
  readonly activeLoadpoint: LoadpointState;
  readonly onClose: () => void;
  readonly onSavePlan: (plan: AiChargePlanProposal) => void;
  readonly onSaveAudit: (audit: AiSolarAuditReport) => void;
  readonly onApplyPlanToLoadpoint: (plan: AiChargePlanProposal) => void;
}

export function AiStrategistDrawer({
  isOpen,
  workspace,
  activeLoadpoint,
  onClose,
  onSavePlan,
  onSaveAudit,
  onApplyPlanToLoadpoint,
}: AiStrategistDrawerProps) {
  const [mode, setMode] = useState<StrategistMode>('trip-plan');
  const [promptInput, setPromptInput] = useState<string>('');
  const [streaming, setStreaming] = useState<boolean>(false);
  const [streamPreview, setStreamPreview] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [appliedMessage, setAppliedMessage] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  if (!isOpen) return null;

  const sym = getCurrencySymbol(workspace.currency);

  const handleLoadSample = () => {
    setErrorMessage(null);
    setAppliedMessage(null);
    if (mode === 'trip-plan') {
      setPromptInput(SAMPLE_TRIP_PROMPT.replace('€', sym));
    } else {
      setPromptInput(SAMPLE_AUDIT_PROMPT);
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
  };

  const handleGenerate = async () => {
    setErrorMessage(null);
    setAppliedMessage(null);
    setStreamPreview('');

    const controller = new AbortController();
    abortRef.current = controller;
    setStreaming(true);

    try {
      const messages =
        mode === 'trip-plan'
          ? buildTripPlanMessages(workspace, activeLoadpoint, promptInput)
          : buildSolarAuditMessages(workspace, promptInput);

      const result = await streamEnergyOptimizerTurn({
        feature:
          mode === 'trip-plan'
            ? 'AI Trip & Tariff Charge Plan Builder'
            : 'AI Solar Self-Consumption Audit',
        messages,
        signal: controller.signal,
        onDelta: (_chunk, fullText) => {
          setStreamPreview(fullText);
        },
      });

      if (result.status === 'connection-required' || result.status === 'canceled') {
        // Nimi Center handles connection onboarding cleanly without redundant error toasts
        return;
      }

      if (result.status === 'failed') {
        setErrorMessage(result.message);
        return;
      }

      if (mode === 'trip-plan') {
        const parsed = parseAiChargePlan(result.text, activeLoadpoint);
        if (!parsed) {
          setErrorMessage(
            'Could not parse a structured charging plan JSON from the model response. Try regenerating.',
          );
          return;
        }
        onSavePlan(parsed);
      } else {
        const parsedAudit = parseSolarAudit(result.text);
        if (!parsedAudit) {
          setErrorMessage(
            'Could not parse a structured solar audit JSON from the model response. Try regenerating.',
          );
          return;
        }
        onSaveAudit(parsedAudit);
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error));
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setStreaming(false);
    }
  };

  const handleApplyPlan = (plan: AiChargePlanProposal) => {
    onApplyPlanToLoadpoint(plan);
    setAppliedMessage(
      `Applied ${getChargeModeLabel(plan.mode)} mode · ${plan.targetSocPct}% SoC by ${plan.departureTime} (cap ${formatMoney(plan.maxGridPrice, workspace.currency)}/kWh) to ${activeLoadpoint.title}.`,
    );
  };

  const activePlan = workspace.lastAiPlan;
  const activeAudit = workspace.lastAiAudit;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      style={{ backgroundColor: 'rgba(1, 3, 34, 0.56)', backdropFilter: 'blur(4px)' }}
      onClick={onClose}
    >
      <aside
        data-testid="evcc-ai-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="AI Solar & EV Charge Strategist"
        className="flex h-full w-full max-w-lg flex-col border-l shadow-2xl"
        style={{
          backgroundColor: 'var(--evcc-surface)',
          borderColor: 'var(--evcc-border)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drawer Header */}
        <div
          className="flex items-center justify-between gap-3 border-b px-5 py-4"
          style={{ borderColor: 'var(--evcc-border)' }}
        >
          <div className="flex items-center gap-2.5">
            <div
              className="flex h-9 w-9 items-center justify-center rounded-xl"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--evcc-primary) 16%, transparent)',
                color: 'var(--evcc-primary)',
              }}
            >
              <Sparkles className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold uppercase tracking-wider">
                AI Solar &amp; EV Charge Strategist
              </h2>
              <p className="text-[11px]" style={{ color: 'var(--evcc-muted)' }}>
                Active: {activeLoadpoint.vehicleName} ({activeLoadpoint.currentSocPct}% SoC)
              </p>
            </div>
          </div>

          <button
            type="button"
            aria-label="Close AI Strategist drawer"
            onClick={onClose}
            className="evcc-subcard flex h-8 w-8 cursor-pointer items-center justify-center"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Model Pill mounted ONLY inside this on-demand AI drawer */}
        <div
          className="flex items-center justify-between gap-2 border-b px-5 py-2.5 text-xs"
          style={{
            borderColor: 'var(--evcc-border)',
            backgroundColor: 'var(--evcc-surface-alt)',
          }}
        >
          <span className="font-semibold" style={{ color: 'var(--evcc-muted)' }}>
            Model Slot
          </span>
          <nimi-model-pill slot-id={SLOT_ENERGY_OPTIMIZER}></nimi-model-pill>
        </div>

        {/* Mode Switcher */}
        <div className="px-5 pt-4">
          <div className="grid grid-cols-2 gap-1 rounded-xl p-1 evcc-subcard">
            <button
              type="button"
              onClick={() => {
                setMode('trip-plan');
                setErrorMessage(null);
              }}
              className="flex cursor-pointer items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold transition-all"
              style={
                mode === 'trip-plan'
                  ? { backgroundColor: 'var(--evcc-primary)', color: 'var(--evcc-primary-fg)' }
                  : { color: 'var(--evcc-muted)' }
              }
            >
              <Route className="h-3.5 w-3.5" />
              <span>Trip &amp; Tariff Plan</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('solar-audit');
                setErrorMessage(null);
              }}
              className="flex cursor-pointer items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold transition-all"
              style={
                mode === 'solar-audit'
                  ? { backgroundColor: 'var(--evcc-primary)', color: 'var(--evcc-primary-fg)' }
                  : { color: 'var(--evcc-muted)' }
              }
            >
              <ClipboardCheck className="h-3.5 w-3.5" />
              <span>Monthly Solar Audit</span>
            </button>
          </div>
        </div>

        {/* Drawer Body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="evcc-ai-textarea" className="text-xs font-bold">
                {mode === 'trip-plan'
                  ? 'Describe your upcoming trip or tariff goal'
                  : 'Ask about your solar self-consumption & sessions'}
              </label>
              <button
                type="button"
                data-testid="evcc-ai-sample-btn"
                onClick={handleLoadSample}
                className="cursor-pointer rounded-md px-2 py-1 text-[11px] font-bold underline decoration-dotted underline-offset-2"
                style={{ color: 'var(--evcc-primary)' }}
              >
                Load sample
              </button>
            </div>

            <textarea
              id="evcc-ai-textarea"
              data-testid="evcc-ai-input"
              rows={3}
              value={promptInput}
              onChange={(e) => setPromptInput(e.target.value)}
              placeholder={
                mode === 'trip-plan'
                  ? `e.g. Need 85% battery by 07:30 tomorrow for a 260 km highway drive; prefer solar + cheapest night tariff under ${sym}0.14/kWh`
                  : 'e.g. Analyze my logged sessions and suggest optimal PV vs night-tariff caps'
              }
              className="evcc-subcard w-full resize-none p-3 text-xs leading-relaxed outline-none focus:ring-2"
              style={{ color: 'var(--evcc-text)' }}
            />

            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="evcc-ai-generate-btn"
                disabled={streaming}
                onClick={() => void handleGenerate()}
                className="flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl py-2.5 text-xs font-bold transition-all hover:brightness-105 disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--evcc-primary)',
                  color: 'var(--evcc-primary-fg)',
                }}
              >
                {streaming ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Optimizing with Nimi AI…</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="h-4 w-4" />
                    <span>
                      {mode === 'trip-plan' ? 'Build Charge Plan' : 'Run Solar Audit'}
                    </span>
                  </>
                )}
              </button>

              {streaming && (
                <button
                  type="button"
                  onClick={handleCancel}
                  className="evcc-subcard flex cursor-pointer items-center gap-1 px-3 py-2.5 text-xs font-bold"
                >
                  <Square className="h-3.5 w-3.5" />
                  <span>Stop</span>
                </button>
              )}
            </div>
          </div>

          {/* Error Banner */}
          {errorMessage && (
            <div
              data-testid="evcc-ai-error"
              role="alert"
              className="flex items-start gap-2 rounded-xl p-3 text-xs font-semibold"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--evcc-red) 14%, transparent)',
                border: '1px solid color-mix(in srgb, var(--evcc-red) 40%, transparent)',
                color: 'var(--evcc-red)',
              }}
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Applied Confirmation */}
          {appliedMessage && (
            <div
              className="flex items-start gap-2 rounded-xl p-3 text-xs font-semibold"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--evcc-primary) 16%, transparent)',
                border: '1px solid color-mix(in srgb, var(--evcc-primary) 42%, transparent)',
                color: 'var(--evcc-primary)',
              }}
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{appliedMessage}</span>
            </div>
          )}

          {/* Live Streaming Output Preview */}
          {streaming && streamPreview && (
            <div className="evcc-subcard p-3">
              <div className="mb-1 text-[11px] font-bold uppercase" style={{ color: 'var(--evcc-muted)' }}>
                Streaming Response
              </div>
              <pre className="max-h-44 overflow-auto whitespace-pre-wrap text-[11px] leading-relaxed">
                {streamPreview}
              </pre>
            </div>
          )}

          {/* Structured Trip & Tariff Plan Result */}
          {mode === 'trip-plan' && activePlan && (
            <div className="evcc-subcard space-y-3 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--evcc-primary)' }}>
                  Recommended Charge Plan
                </span>
                <span className="text-[11px] font-semibold" style={{ color: 'var(--evcc-muted)' }}>
                  AI Advisory · Review before applying
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2.5 text-xs tabular-nums">
                <div className="evcc-card p-2.5">
                  <div className="text-[11px]" style={{ color: 'var(--evcc-muted)' }}>Charge Mode</div>
                  <div className="mt-0.5 text-sm font-extrabold" style={{ color: 'var(--evcc-primary)' }}>
                    {getChargeModeLabel(activePlan.mode)}
                  </div>
                </div>
                <div className="evcc-card p-2.5">
                  <div className="text-[11px]" style={{ color: 'var(--evcc-muted)' }}>Target SoC</div>
                  <div className="mt-0.5 text-sm font-extrabold">{activePlan.targetSocPct}%</div>
                </div>
                <div className="evcc-card p-2.5">
                  <div className="text-[11px]" style={{ color: 'var(--evcc-muted)' }}>Departure</div>
                  <div className="mt-0.5 text-sm font-extrabold">{activePlan.departureTime}</div>
                </div>
                <div className="evcc-card p-2.5">
                  <div className="text-[11px]" style={{ color: 'var(--evcc-muted)' }}>Max Grid Cap</div>
                  <div className="mt-0.5 text-sm font-extrabold">
                    {formatMoney(activePlan.maxGridPrice, workspace.currency)}/kWh
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between rounded-lg px-3 py-2 text-xs tabular-nums evcc-card">
                <span>
                  Est. Cost: <strong>{formatMoney(activePlan.estimatedCost, workspace.currency)}</strong>
                </span>
                <span>
                  Est. Solar Share:{' '}
                  <strong style={{ color: 'var(--evcc-primary)' }}>
                    {activePlan.estimatedSolarSharePct}%
                  </strong>
                </span>
              </div>

              <p className="text-xs leading-relaxed" style={{ color: 'var(--evcc-text)' }}>
                {activePlan.rationale}
              </p>

              {activePlan.scheduleTips.length > 0 && (
                <ul className="space-y-1 text-xs" style={{ color: 'var(--evcc-muted)' }}>
                  {activePlan.scheduleTips.map((tip, idx) => (
                    <li key={idx} className="flex items-start gap-1.5">
                      <span style={{ color: 'var(--evcc-primary)' }}>•</span>
                      <span>{tip}</span>
                    </li>
                  ))}
                </ul>
              )}

              <button
                type="button"
                data-testid="evcc-ai-apply-btn"
                onClick={() => handleApplyPlan(activePlan)}
                className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl py-2.5 text-xs font-bold transition-all hover:brightness-105"
                style={{
                  backgroundColor: 'var(--evcc-primary)',
                  color: 'var(--evcc-primary-fg)',
                }}
              >
                <CheckCircle2 className="h-4 w-4" />
                <span>Apply Charge Plan to Loadpoint</span>
              </button>
            </div>
          )}

          {/* Structured Monthly Solar Audit Result */}
          {mode === 'solar-audit' && activeAudit && (
            <div className="evcc-subcard space-y-3 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--evcc-primary)' }}>
                  Solar Self-Consumption Audit
                </span>
                <span
                  className="rounded-full px-2.5 py-0.5 text-xs font-extrabold tabular-nums"
                  style={{
                    backgroundColor: 'color-mix(in srgb, var(--evcc-primary) 18%, transparent)',
                    color: 'var(--evcc-primary)',
                  }}
                >
                  Score {activeAudit.score}/100
                </span>
              </div>

              <p className="text-sm font-bold">{activeAudit.headline}</p>

              {activeAudit.findings.length > 0 && (
                <ul className="space-y-1 text-xs" style={{ color: 'var(--evcc-muted)' }}>
                  {activeAudit.findings.map((finding, idx) => (
                    <li key={idx} className="flex items-start gap-1.5">
                      <span style={{ color: 'var(--evcc-primary)' }}>•</span>
                      <span>{finding}</span>
                    </li>
                  ))}
                </ul>
              )}

              {activeAudit.recommendations.length > 0 && (
                <div className="space-y-2">
                  {activeAudit.recommendations.map((rec, idx) => (
                    <div key={idx} className="evcc-card p-3 text-xs">
                      <div className="flex items-center justify-between gap-2 font-bold">
                        <span>{rec.title}</span>
                        <span style={{ color: 'var(--evcc-primary)' }}>{rec.impact}</span>
                      </div>
                      {rec.detail && (
                        <p className="mt-1" style={{ color: 'var(--evcc-muted)' }}>
                          {rec.detail}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {activeAudit.suggestedMode && (
                <button
                  type="button"
                  onClick={() =>
                    handleApplyPlan({
                      loadpointId: activeLoadpoint.id,
                      mode: activeAudit.suggestedMode!,
                      targetSocPct: activeLoadpoint.targetSocPct,
                      departureTime: activeLoadpoint.departureTime,
                      maxGridPrice:
                        activeAudit.suggestedMaxGridPrice ?? activeLoadpoint.maxGridPrice,
                      estimatedCost: 0,
                      estimatedSolarSharePct: 80,
                      rationale: activeAudit.headline,
                      scheduleTips: [],
                      generatedAt: activeAudit.generatedAt,
                      rawText: activeAudit.rawText,
                    })
                  }
                  className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl py-2 text-xs font-bold"
                  style={{
                    backgroundColor: 'var(--evcc-primary)',
                    color: 'var(--evcc-primary-fg)',
                  }}
                >
                  <CheckCircle2 className="h-4 w-4" />
                  <span>
                    Apply Suggested {getChargeModeLabel(activeAudit.suggestedMode)} Mode
                  </span>
                </button>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
