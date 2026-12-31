/** Fonction serveur delete-account (Deno) : clés nouvelles et anciennes, et seulement SON compte. */
const mockCreateClient = jest.fn();
jest.mock('npm:@supabase/supabase-js@2', () => ({ createClient: mockCreateClient }), {
  virtual: true,
});

type Reply = { status: number; body: unknown };
type Handler = (req: unknown) => Promise<Reply>;
const scope = globalThis as unknown as { Deno?: unknown; Response: unknown };
const realResponse = scope.Response;

const getUser = jest.fn();
const deleteUser = jest.fn();
const remove = jest.fn();

function load(env: Record<string, string>): Handler {
  let handler: Handler | null = null;
  scope.Deno = {
    env: { get: (k: string) => env[k] },
    serve: (h: Handler) => (handler = h),
  };
  jest.isolateModules(() => {
    // Exclue du projet TypeScript (code Deno) : chargée par son chemin.
    jest.requireActual('../../../../supabase/functions/delete-account/index.ts');
  });
  return handler!;
}
const call = (handler: Handler, authorization: string | null) =>
  handler({ method: 'POST', headers: { get: () => authorization } });

const URL = 'https://projet.supabase.co';
beforeEach(() => {
  jest.clearAllMocks();
  scope.Response = class {
    status: number;
    body: unknown;
    constructor(body: string, init?: { status?: number }) {
      this.status = init?.status ?? 200;
      this.body = JSON.parse(body);
    }
  };
  getUser.mockImplementation(async (token: string) =>
    token === 'jeton-A'
      ? { data: { user: { id: 'A' } }, error: null }
      : { data: { user: null }, error: { message: 'bad jwt' } },
  );
  deleteUser.mockResolvedValue({ error: null });
  remove.mockResolvedValue({ error: null });
  mockCreateClient.mockReturnValue({
    auth: { getUser, admin: { deleteUser } },
    storage: {
      from: () => ({
        list: async () => ({ data: [{ id: 'f', name: 'photo.jpg' }], error: null }),
        remove,
      }),
    },
  });
});
afterAll(() => {
  scope.Response = realResponse;
  delete scope.Deno;
});

describe('delete-account', () => {
  it.each([
    [
      'nouvelle clé, anciennes clés désactivées',
      { SUPABASE_SECRET_KEYS: '{"default":"sb_secret_x"}' },
      'sb_secret_x',
    ],
    [
      'les deux présentes : la nouvelle',
      { SUPABASE_SECRET_KEYS: '{"default":"sb_secret_x"}', SUPABASE_SERVICE_ROLE_KEY: 'ancienne' },
      'sb_secret_x',
    ],
    ['ancienne clé seule', { SUPABASE_SERVICE_ROLE_KEY: 'ancienne' }, 'ancienne'],
    [
      'JSON illisible : ancienne clé',
      { SUPABASE_SECRET_KEYS: '{oups', SUPABASE_SERVICE_ROLE_KEY: 'ancienne' },
      'ancienne',
    ],
  ])('%s', async (_label, env, key) => {
    const res = await call(load({ SUPABASE_URL: URL, ...env }), 'Bearer jeton-A');
    expect(res).toMatchObject({ status: 200, body: { ok: true, files: 2 } });
    expect(mockCreateClient).toHaveBeenCalledTimes(1);
    expect(mockCreateClient.mock.calls[0].slice(0, 2)).toEqual([URL, key]);
    expect(remove).toHaveBeenCalledWith(['A/photo.jpg']);
    expect(deleteUser).toHaveBeenCalledWith('A');
  });

  it('refuse sans jeton ou avec un jeton invalide, sans rien supprimer', async () => {
    const handler = load({ SUPABASE_URL: URL, SUPABASE_SERVICE_ROLE_KEY: 'k' });
    for (const header of [null, '', 'Bearer ', 'Bearer faux'])
      expect((await call(handler, header)).status).toBe(401);
    expect(remove).not.toHaveBeenCalled();
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('garde le compte si ses fichiers n’ont pas pu être effacés', async () => {
    remove.mockResolvedValue({ error: { message: 'panne' } });
    const handler = load({ SUPABASE_URL: URL, SUPABASE_SERVICE_ROLE_KEY: 'k' });
    expect((await call(handler, 'Bearer jeton-A')).status).toBe(500);
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('sans aucune clé : erreur de configuration', async () => {
    const res = await call(load({ SUPABASE_URL: URL }), 'Bearer jeton-A');
    expect(res).toMatchObject({ status: 500, body: { error: 'server_misconfigured' } });
  });
});
