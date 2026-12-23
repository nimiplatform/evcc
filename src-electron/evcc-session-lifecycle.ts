export interface EvccSessionLifecycleOptions {
  readonly onClearCredentials?: () => Promise<void> | void;
  readonly onRelockHardware?: () => void;
  readonly resetRenderer: () => void;
}

export interface EvccSessionLifecycleController {
  readonly onSessionInvalidated: () => void;
}

export function createEvccSessionLifecycleHandlers(
  options: EvccSessionLifecycleOptions,
): EvccSessionLifecycleController {
  return {
    onSessionInvalidated(): void {
      options.onRelockHardware?.();
      void Promise.resolve(options.onClearCredentials?.()).finally(() => {
        options.resetRenderer();
      });
    },
  };
}
