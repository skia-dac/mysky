import { startDeadline } from '@/shared/timeout';

/** Une requête sans réponse est abandonnée après 30 s : sinon la synchronisation resterait bloquée. */
export const REQUEST_TIMEOUT_MS = 30_000;
/** Fichiers (jusqu'à 25 Mo sur un réseau lent) et suppression du compte (qui efface les fichiers). */
export const LONG_TIMEOUT_MS = 5 * 60_000;

const BODY_READERS = ['text', 'json', 'arrayBuffer', 'blob'] as const;

/** `fetch` du client Supabase : le délai couvre la réponse ET la lecture de son contenu. */
export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const url = input instanceof URL ? input.href : typeof input === 'string' ? input : input.url;
  const long = url.includes('/storage/') || url.includes('/functions/');
  const deadline = startDeadline(long ? LONG_TIMEOUT_MS : REQUEST_TIMEOUT_MS);
  const caller = init?.signal;
  // Une annulation demandée par l'appelant reste possible.
  const signal = caller ? anySignal(caller, deadline.signal) : deadline.signal;
  try {
    const response = await deadline.race(fetch(input, { ...init, signal }));
    for (const name of BODY_READERS) {
      const read = response[name].bind(response) as () => Promise<never>;
      response[name] = () => deadline.race(read()).finally(deadline.clear);
    }
    return response;
  } catch (e) {
    deadline.clear();
    throw e;
  }
}

function anySignal(a: AbortSignal, b: AbortSignal): AbortSignal {
  const controller = new AbortController();
  for (const s of [a, b]) {
    if (s.aborted) controller.abort();
    else s.addEventListener('abort', () => controller.abort());
  }
  return controller.signal;
}
