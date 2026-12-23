import type {
  NimiModelPillIntrinsicProps,
  NimiShellIntrinsicProps,
} from '@nimiplatform/app-shell';
import type { EvccHostBridge } from './evcc/types';

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'nimi-shell': NimiShellIntrinsicProps;
      'nimi-model-pill': NimiModelPillIntrinsicProps;
    }
  }
}

declare global {
  interface Window {
    evccNimiHost?: EvccHostBridge;
  }
}

export {};
