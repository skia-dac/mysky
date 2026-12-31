import { useSyncExternalStore } from 'react';

import type { SyncBlock } from './remote';

/**
 * État de la synchronisation affiché dans l'app (en mémoire ; la date de dernière synchro est en
 * base). `updateRequired` (app trop ancienne) et `consentRequired` (accord âge / parent manquant) :
 * le serveur refuse l'envoi, la file est gardée, et l'app ne réessaie pas toute seule.
 */
export type SyncStatus = {
  state: 'idle' | 'syncing' | 'offline' | 'error' | SyncBlock;
  lastError: string | null;
};

let status: SyncStatus = { state: 'idle', lastError: null };
const listeners = new Set<() => void>();

export function setSyncStatus(next: Partial<SyncStatus>): void {
  status = { ...status, ...next };
  listeners.forEach((l) => l());
}

export function getSyncStatus(): SyncStatus {
  return status;
}

/** Ce que l'utilisateur doit faire pour que la synchronisation reprenne, ou null. */
export function syncBlock(s: SyncStatus = status): SyncBlock | null {
  return s.state === 'updateRequired' || s.state === 'consentRequired' ? s.state : null;
}

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => status,
    () => status,
  );
}
