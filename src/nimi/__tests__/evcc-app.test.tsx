import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { EVCC_STORAGE_KEY } from '../../evcc/storage';
import {
  getActiveNimiOperationCount,
  registerActiveNimiOperation,
  setRequireRuntimeOverride,
} from '../runtime';

function mountMockShellElement(): HTMLElement {
  const existing = document.querySelector('nimi-shell');
  existing?.remove();
  const shell = document.createElement('nimi-shell');
  shell.setAttribute('app-id', 'io.github.nimiplatform.evcc');
  Object.defineProperty(shell, 'scope', { value: null, writable: true, configurable: true });
  document.body.appendChild(shell);
  return shell;
}

describe('evcc Nimi App end-to-end UI, AI drawer, and passive lifecycle', () => {
  beforeEach(() => {
    window.localStorage.clear();
    setRequireRuntimeOverride(null);
    mountMockShellElement();
  });

  afterEach(() => {
    setRequireRuntimeOverride(null);
    document.querySelector('nimi-shell')?.remove();
  });

  it('opens immediately offline with live SVG flow, zero startup Nimi prompts, and hides model pill until drawer opens', () => {
    const requireSpy = vi.fn();
    setRequireRuntimeOverride(requireSpy as never);

    render(<App />);

    expect(screen.getByTestId('evcc-flow-svg')).toBeInTheDocument();
    expect(screen.getByTestId('evcc-target-soc')).toHaveTextContent('80%');
    expect(screen.getByTestId('evcc-active-mode')).toHaveTextContent('PV');
    // No startup runtime prompt
    expect(requireSpy).not.toHaveBeenCalled();
    // <nimi-model-pill> must NOT exist outside the on-demand AI drawer
    expect(document.querySelector('nimi-model-pill')).toBeNull();

    // Opening AI drawer mounts <nimi-model-pill slot-id="energy_optimizer">
    fireEvent.click(screen.getByTestId('evcc-open-ai-btn'));
    expect(screen.getByTestId('evcc-ai-drawer')).toBeInTheDocument();
    const pill = document.querySelector('nimi-model-pill');
    expect(pill).not.toBeNull();
    expect(pill?.getAttribute('slot-id')).toBe('energy_optimizer');
  });

  it('navigates across Energy Flow, Tariff Planner, and Sessions views', () => {
    render(<App />);

    fireEvent.click(screen.getByTestId('evcc-nav-planner'));
    expect(screen.getByText(/24-Hour Dynamic Tariff/i)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('evcc-nav-sessions'));
    expect(screen.getByText(/Charging Sessions Ledger/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Polestar 2 Long Range/i).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByTestId('evcc-nav-flow'));
    expect(screen.getByTestId('evcc-flow-svg')).toBeInTheDocument();
  });

  it('generates a structured AI Charge Plan and applies it to the active loadpoint in one click', async () => {
    const scopeController = new AbortController();
    const mockJson = JSON.stringify({
      mode: 'minpv',
      targetSocPct: 85,
      departureTime: '07:30',
      maxGridPrice: 0.14,
      estimatedCost: 2.18,
      estimatedSolarSharePct: 58,
      rationale: 'Captures afternoon rooftop solar and finishes in cheap 02:00–04:00 wind slots.',
      scheduleTips: ['PV surplus afternoon', 'Off-peak wind night under €0.14/kWh'],
    });

    const requireSpy = vi.fn(async () => ({
      ok: true as const,
      scope: {
        signal: scopeController.signal,
        client: {
          ai: {
            text: {
              streamTurn: vi.fn(async () => ({
                cancel: vi.fn(),
                async *[Symbol.asyncIterator]() {
                  yield { type: 'delta', text: 'Plan ready:\n```json\n' };
                  yield { type: 'delta', text: mockJson };
                  yield { type: 'delta', text: '\n```' };
                  yield { type: 'completed' };
                },
              })),
            },
          },
        },
      },
    }));
    setRequireRuntimeOverride(requireSpy as never);

    render(<App />);
    expect(screen.getByTestId('evcc-target-soc')).toHaveTextContent('80%');
    expect(screen.getByTestId('evcc-active-mode')).toHaveTextContent('PV');

    fireEvent.click(screen.getByTestId('evcc-open-ai-btn'));
    fireEvent.click(screen.getByTestId('evcc-ai-sample-btn'));
    expect((screen.getByTestId('evcc-ai-input') as HTMLTextAreaElement).value).toContain('85%');

    fireEvent.click(screen.getByTestId('evcc-ai-generate-btn'));

    const applyBtn = await screen.findByTestId('evcc-ai-apply-btn');
    fireEvent.click(applyBtn);

    await waitFor(() => {
      expect(screen.getByTestId('evcc-target-soc')).toHaveTextContent('85%');
      expect(screen.getByTestId('evcc-active-mode')).toHaveTextContent('Min+PV');
    });
  });

  it('shows evcc-ai-error on AI failure and stays silent on connection-required', async () => {
    const scopeController = new AbortController();
    setRequireRuntimeOverride(
      vi.fn(async () => ({
        ok: true as const,
        scope: {
          signal: scopeController.signal,
          client: {
            ai: {
              text: {
                streamTurn: vi.fn(async () => ({
                  cancel: vi.fn(),
                  async *[Symbol.asyncIterator]() {
                    yield { type: 'failed', reasonCode: 'MODEL_UNAVAILABLE' };
                  },
                })),
              },
            },
          },
        },
      })) as never,
    );

    render(<App />);
    fireEvent.click(screen.getByTestId('evcc-open-ai-btn'));
    fireEvent.click(screen.getByTestId('evcc-ai-generate-btn'));

    const errBanner = await screen.findByTestId('evcc-ai-error');
    expect(errBanner).toHaveTextContent('MODEL_UNAVAILABLE');

    // Now simulate connection-required: drawer cancels cleanly with no fake error banner
    setRequireRuntimeOverride(
      vi.fn(async () => ({
        ok: false as const,
        reason: 'disconnected' as const,
        reasonCode: 'NIMI_CONNECTION_REQUIRED' as const,
        prompted: true,
      })) as never,
    );
    fireEvent.click(screen.getByTestId('evcc-ai-generate-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('evcc-ai-error')).toBeNull();
    });
  });

  it('retains local loadpoints, edits, and sessions across transient disconnect while aborting in-flight Nimi ops', async () => {
    const shell = mountMockShellElement();
    render(<App />);

    // Mutate active loadpoint mode and target SoC
    fireEvent.click(screen.getByTestId('evcc-mode-btn-now'));
    fireEvent.change(screen.getByTestId('evcc-target-soc-slider'), { target: { value: '95' } });
    expect(screen.getByTestId('evcc-active-mode')).toHaveTextContent('Fast');
    expect(screen.getByTestId('evcc-target-soc')).toHaveTextContent('95%');

    const abortSpy = vi.fn();
    registerActiveNimiOperation(abortSpy);
    expect(getActiveNimiOperationCount()).toBe(1);

    // Fire transient disconnect (scope: null, retained: true)
    act(() => {
      shell.dispatchEvent(
        new CustomEvent('nimi:scope-change', {
          detail: { scope: null, retained: true, reason: 'transient-disconnect' },
        }),
      );
    });

    // In-flight Nimi operation aborted, yet local evcc workspace & localStorage remain 100% intact
    expect(abortSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('evcc-active-mode')).toHaveTextContent('Fast');
    expect(screen.getByTestId('evcc-target-soc')).toHaveTextContent('95%');
    expect(window.localStorage.getItem(EVCC_STORAGE_KEY)).toContain('"targetSocPct":95');
  });
});
