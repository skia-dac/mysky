/** Fonction serveur purge-feedback (Deno) : captures de plus de 12 mois, et elles seules. */
const mockCreateClient = jest.fn();
jest.mock('npm:@supabase/supabase-js@2', () => ({ createClient: mockCreateClient }), {
  virtual: true,
});

type Reply = { status: number; body: unknown };
type Handler = (req: unknown) => Promise<Reply>;
const scope = globalThis as unknown as { Deno?: unknown; Response: unknown };
const realResponse = scope.Response;
const remove = jest.fn();
const ENV = {
  SUPABASE_URL: 'https://projet.supabase.co',
  SUPABASE_SECRET_KEYS: '{"default":"sb_secret_x"}',
  PURGE_SECRET: 'mot-de-passe',
};

function load(env: Record<string, string>): Handler {
  let handler: Handler | null = null;
  scope.Deno = {
    env: { get: (k: string) => env[k] },
    serve: (h: Handler) => (handler = h),
  };
  jest.isolateModules(() => {
    jest.requireActual('../../../../supabase/functions/purge-feedback/index.ts');
  });
  return handler!;
}
const call = (handler: Handler, secret: string | null, method = 'POST') =>
  handler({ method, headers: { get: () => secret } });

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const TREE: Record<string, { id: string | null; name: string; created_at?: string }[]> = {
  '': [
    { id: null, name: 'A' },
    { id: null, name: 'B' },
  ],
  A: [
    { id: '1', name: 'vieux.jpg', created_at: ago(400) },
    { id: '2', name: 'recent.jpg', created_at: ago(300) },
  ],
  B: [{ id: '3', name: 'vieux.jpg', created_at: ago(900) }],
};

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
  remove.mockResolvedValue({ error: null });
  mockCreateClient.mockReturnValue({
    storage: {
      from: () => ({ list: async (p: string) => ({ data: TREE[p] ?? [], error: null }), remove }),
    },
  });
});
afterAll(() => {
  scope.Response = realResponse;
  delete scope.Deno;
});

it('efface seulement les captures de plus de 12 mois', async () => {
  const reply = await call(load(ENV), 'mot-de-passe');
  expect(reply).toMatchObject({ status: 200, body: { ok: true, files: 2 } });
  expect(remove).toHaveBeenCalledWith(['A/vieux.jpg', 'B/vieux.jpg']);
});

it('refuse sans le bon secret, ou si le secret n’est pas configuré', async () => {
  expect((await call(load(ENV), null)).status).toBe(401);
  expect((await call(load(ENV), 'autre')).status).toBe(401);
  expect((await call(load({ ...ENV, PURGE_SECRET: '' }), '')).status).toBe(500);
  expect((await call(load(ENV), 'mot-de-passe', 'GET')).status).toBe(405);
  expect(remove).not.toHaveBeenCalled();
});

it('dit l’échec si Storage refuse', async () => {
  remove.mockResolvedValue({ error: { message: 'non' } });
  expect((await call(load(ENV), 'mot-de-passe')).status).toBe(500);
});
