import { useRef, useState } from 'react';
import { Send, Sparkles, Square, X } from 'lucide-react';
import type { EvccLiveSnapshot } from '../evcc/types';
import {
  STRATEGIST_QUICK_PROMPTS,
  STRATEGIST_SAFETY_NOTICE,
  streamStrategistAdvice,
} from '../nimi/strategist';

interface AiStrategistDrawerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly snapshot: EvccLiveSnapshot | null;
  readonly serverOrigin: string | null;
}

export function AiStrategistDrawer({
  open,
  onClose,
  snapshot,
  serverOrigin,
}: AiStrategistDrawerProps) {
  const [prompt, setPrompt] = useState('');
  const [output, setOutput] = useState('');
  const [status, setStatus] = useState<'idle' | 'streaming' | 'error' | 'connection-required'>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  if (!open) return null;

  const runPrompt = async (text: string) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setOutput('');
    setErrorMessage(null);
    setStatus('streaming');

    const result = await streamStrategistAdvice({
      prompt: text,
      snapshot,
      serverOrigin,
      signal: controller.signal,
      onDelta: (_chunk, fullText) => setOutput(fullText),
    });

    if (result.status === 'completed') {
      setOutput(result.text);
      setStatus('idle');
    } else if (result.status === 'canceled') {
      setStatus('idle');
    } else if (result.status === 'connection-required') {
      setStatus('connection-required');
    } else {
      setErrorMessage(result.message);
      setStatus('error');
    }
  };

  return (
    <aside className="fixed inset-y-0 right-0 z-40 w-full max-w-md bg-[var(--evcc-surface)] border-l border-[var(--evcc-border)] shadow-xl flex flex-col">
      <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--evcc-border)]">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-[var(--evcc-primary)]" />
          <h2 className="font-semibold text-sm">AI Charging Plan Advisor</h2>
        </div>
        <div className="flex items-center gap-2">
          <nimi-model-pill slot-id="energy_optimizer" />
          <button
            type="button"
            onClick={() => {
              abortRef.current?.abort();
              onClose();
            }}
            aria-label="Close AI Charging Advisor"
            className="p-1 rounded hover:bg-[var(--evcc-surface-alt)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="px-4 py-2.5 bg-[var(--evcc-surface-alt)] border-b border-[var(--evcc-border)] text-xs text-[var(--evcc-muted)]">
        {STRATEGIST_SAFETY_NOTICE}
      </div>

      <div className="p-4 flex-1 overflow-y-auto space-y-3">
        <div className="flex flex-wrap gap-2">
          {STRATEGIST_QUICK_PROMPTS.map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={status === 'streaming'}
              onClick={() => {
                setPrompt(item.prompt);
                void runPrompt(item.prompt);
              }}
              className="text-xs px-2.5 py-1.5 rounded-lg border border-[var(--evcc-border)] hover:bg-[var(--evcc-surface-alt)]"
            >
              {item.label}
            </button>
          ))}
        </div>

        {status === 'connection-required' && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800">
            Connect to Nimi PC in the model pill above to run the on-demand AI Charging Plan Advisor.
          </div>
        )}

        {errorMessage && (
          <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-xs text-red-700">
            {errorMessage}
          </div>
        )}

        {output && (
          <div className="rounded-lg border border-[var(--evcc-border)] bg-[var(--evcc-surface-alt)] p-3.5 text-sm whitespace-pre-wrap leading-relaxed">
            {output}
          </div>
        )}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (prompt.trim()) void runPrompt(prompt);
        }}
        className="p-3 border-t border-[var(--evcc-border)] flex items-end gap-2"
      >
        <textarea
          rows={2}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Ask about PV surplus, dynamic tariffs, or EV charging windows..."
          className="flex-1 rounded-lg border border-[var(--evcc-border)] bg-[var(--evcc-surface-alt)] px-3 py-2 text-sm resize-none"
        />
        {status === 'streaming' ? (
          <button
            type="button"
            onClick={() => abortRef.current?.abort()}
            className="p-2.5 rounded-lg bg-red-600 text-white"
            aria-label="Stop generation"
          >
            <Square className="h-4 w-4" />
          </button>
        ) : (
          <button
            type="submit"
            disabled={!prompt.trim()}
            className="p-2.5 rounded-lg bg-[var(--evcc-primary)] text-[var(--evcc-primary-fg)] disabled:opacity-50"
            aria-label="Send prompt"
          >
            <Send className="h-4 w-4" />
          </button>
        )}
      </form>
    </aside>
  );
}
