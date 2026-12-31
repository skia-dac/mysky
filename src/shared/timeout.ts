/**
 * Délai dépassé. Le message contient « timeout » : c'est ce qui le classe « hors ligne » (et non
 * « erreur ») dans la synchronisation. `AbortError` : supabase-js ne relance pas la requête
 * lui-même, la reprise de la synchronisation s'en charge.
 */
export class TimeoutError extends Error {
  constructor() {
    super('network timeout');
    this.name = 'AbortError';
  }
}

export type Deadline = {
  /** Annulé quand le délai est dépassé, pour libérer la requête native. */
  signal: AbortSignal;
  /** Attend `work`, mais jamais au-delà du délai (même si `work` ignore le signal). */
  race<T>(work: Promise<T>): Promise<T>;
  /** À appeler une fois le travail fini. */
  clear(): void;
};

export function startDeadline(ms: number): Deadline {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new TimeoutError());
      controller.abort();
    }, ms);
  });
  // Personne n'attend peut-être plus : pas d'erreur « non gérée ».
  expired.catch(() => undefined);
  return {
    signal: controller.signal,
    race: (work) => Promise.race([work, expired]),
    clear: () => clearTimeout(timer),
  };
}
