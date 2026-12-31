import { fetchWithTimeout, LONG_TIMEOUT_MS, REQUEST_TIMEOUT_MS } from './fetchWithTimeout';

const never = <T>() => new Promise<T>(() => undefined);
const real = global.fetch;

describe('requêtes avec délai', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    global.fetch = real;
    jest.useRealTimers();
  });

  it.each([
    ['https://x.test/rest/v1/notes', REQUEST_TIMEOUT_MS],
    ['https://x.test/storage/v1/object/a', LONG_TIMEOUT_MS],
    ['https://x.test/functions/v1/delete-account', LONG_TIMEOUT_MS],
  ])('%s : abandonnée après %i ms, requête annulée', async (url, ms) => {
    let signal: AbortSignal | null | undefined;
    global.fetch = jest.fn((_url, init) => {
      signal = init?.signal;
      return never<Response>();
    });
    const failed = jest.fn();
    fetchWithTimeout(url).catch(failed);
    await jest.advanceTimersByTimeAsync(ms - 1);
    expect(failed).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(failed).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('timeout') }),
    );
    expect(signal?.aborted).toBe(true);
  });

  it('réponse commencée mais contenu bloqué : abandonnée aussi ; contenu lu : plus de délai', async () => {
    const response = (text: () => Promise<string>) =>
      ({ text, json: never, arrayBuffer: never, blob: never }) as unknown as Response;
    global.fetch = jest.fn(async () => response(() => never()));
    const blocked = (await fetchWithTimeout('https://x.test/a')).text();
    const check = expect(blocked).rejects.toThrow('timeout');
    await jest.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    await check;

    global.fetch = jest.fn(async () => response(async () => 'ok'));
    expect(await (await fetchWithTimeout('https://x.test/a')).text()).toBe('ok');
    expect(jest.getTimerCount()).toBe(0);
  });
});
