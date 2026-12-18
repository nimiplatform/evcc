import {
  Activity,
  BarChart3,
  Clock3,
  Moon,
  Sparkles,
  Sun,
  Zap,
} from 'lucide-react';
import type { CurrencyCode, ThemeMode } from '../evcc/types';

export type ActiveTab = 'flow' | 'planner' | 'sessions';

interface HeaderProps {
  readonly siteTitle: string;
  readonly activeTab: ActiveTab;
  readonly onSelectTab: (tab: ActiveTab) => void;
  readonly theme: ThemeMode;
  readonly onToggleTheme: () => void;
  readonly currency: CurrencyCode;
  readonly onToggleCurrency: () => void;
  readonly onOpenAiDrawer: () => void;
}

export function Header({
  siteTitle,
  activeTab,
  onSelectTab,
  theme,
  onToggleTheme,
  currency,
  onToggleCurrency,
  onOpenAiDrawer,
}: HeaderProps) {
  const navItems: readonly {
    readonly id: ActiveTab;
    readonly testId: string;
    readonly label: string;
    readonly icon: typeof Activity;
  }[] = [
    { id: 'flow', testId: 'evcc-nav-flow', label: 'Energy Flow', icon: Activity },
    { id: 'planner', testId: 'evcc-nav-planner', label: 'Tariff Planner', icon: Clock3 },
    { id: 'sessions', testId: 'evcc-nav-sessions', label: 'Sessions', icon: BarChart3 },
  ];

  return (
    <header
      className="sticky top-0 z-30 border-b backdrop-blur-md"
      style={{
        backgroundColor: 'color-mix(in srgb, var(--evcc-bg) 88%, transparent)',
        borderColor: 'var(--evcc-border)',
      }}
    >
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        {/* Brand */}
        <div className="flex items-center gap-3">
          <div
            className="flex h-9 w-9 items-center justify-center rounded-xl"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--evcc-primary) 16%, transparent)',
              border: '1px solid color-mix(in srgb, var(--evcc-primary) 42%, transparent)',
            }}
          >
            <Zap className="h-5 w-5" style={{ color: 'var(--evcc-primary)' }} />
          </div>
          <div>
            <div className="flex items-baseline gap-2">
              <span className="text-lg font-bold tracking-tight">evcc</span>
              <span
                className="hidden text-xs font-medium sm:inline"
                style={{ color: 'var(--evcc-muted)' }}
              >
                {siteTitle}
              </span>
            </div>
          </div>
        </div>

        {/* Navigation tabs */}
        <nav aria-label="Primary navigation" className="flex items-center gap-1 rounded-xl p-1 evcc-subcard">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={item.testId}
                onClick={() => onSelectTab(item.id)}
                className="flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all sm:text-sm"
                style={
                  active
                    ? {
                        backgroundColor: 'var(--evcc-primary)',
                        color: 'var(--evcc-primary-fg)',
                      }
                    : {
                        color: 'var(--evcc-muted)',
                      }
                }
              >
                <Icon className="h-4 w-4" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Right controls */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onToggleCurrency}
            title="Switch currency (€ / $)"
            aria-label={`Switch currency (currently ${currency})`}
            className="evcc-subcard cursor-pointer px-2.5 py-1.5 text-xs font-bold transition-opacity hover:opacity-85"
          >
            {currency === 'EUR' ? '€ EUR' : '$ USD'}
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            title={theme === 'dark' ? 'Switch to Light mode' : 'Switch to Dark mode'}
            aria-label={theme === 'dark' ? 'Switch to Light mode' : 'Switch to Dark mode'}
            className="evcc-subcard flex h-8 w-8 cursor-pointer items-center justify-center transition-opacity hover:opacity-85"
          >
            {theme === 'dark' ? (
              <Sun className="h-4 w-4" style={{ color: 'var(--evcc-yellow)' }} />
            ) : (
              <Moon className="h-4 w-4" style={{ color: 'var(--evcc-text)' }} />
            )}
          </button>

          <button
            type="button"
            data-testid="evcc-open-ai-btn"
            onClick={onOpenAiDrawer}
            className="flex cursor-pointer items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold transition-all hover:brightness-105 sm:text-sm"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--evcc-primary) 16%, transparent)',
              border: '1px solid color-mix(in srgb, var(--evcc-primary) 50%, transparent)',
              color: 'var(--evcc-primary)',
            }}
          >
            <Sparkles className="h-4 w-4" />
            <span>AI Strategist</span>
          </button>
        </div>
      </div>
    </header>
  );
}
