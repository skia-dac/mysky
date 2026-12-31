import type { SupabaseClient } from '@supabase/supabase-js';

import { AppError } from '@/shared/errors';

import { addReport, buildReport, cleanStack, MAX_REPORTS } from './domain';
import {
  errorReportsEnabled,
  recordError,
  sendErrorReports,
  setErrorReportsEnabled,
} from './service';

jest.mock('expo-file-system', () => {
  const files = new Map<string, string>();
  class File {
    path: string;
    constructor(...parts: string[]) {
      this.path = parts.join('/');
    }
    get exists() {
      return files.has(this.path);
    }
    create() {
      files.set(this.path, '');
    }
    write(text: string) {
      files.set(this.path, text);
    }
    textSync() {
      return files.get(this.path) ?? '';
    }
    delete() {
      files.delete(this.path);
    }
  }
  return { File, Paths: { document: 'doc' }, __files: files };
});
const files = (jest.requireMock('expo-file-system') as { __files: Map<string, string> }).__files;
const stored = () => [...files.values()].join('');

function boom(message = 'Note de Awa : secret'): Error {
  const e = new TypeError(message);
  e.stack = `TypeError: ${message}\n    at saveNote (address at index.android.bundle:1:1234)\n    at /data/user/0/app/index.android.bundle:1:99\n    at Awa (secret)`;
  return e;
}
const context = { id: 'i', appVersion: '1', os: 'android 35', at: 'now' };

beforeEach(() => files.clear());

describe('contenu d’un rapport', () => {
  it('garde les positions dans le code, jamais le message', () => {
    expect(cleanStack(boom())).toBe(
      'saveNote index.android.bundle:1:1234\n? index.android.bundle:1:99',
    );
    // Un message qui imite une ligne de pile est retiré lui aussi.
    expect(cleanStack(boom('x\n    at Awa (note.js:1:1)'))).not.toContain('Awa');
    const r = buildReport(boom(), 'note secrète', true, context);
    expect(JSON.stringify(r)).not.toMatch(/Awa|secr/);
    expect(r).toMatchObject({ name: 'TypeError', place: null, fatal: true });
  });

  it('lit une pile iPhone, et la vraie cause d’une AppError sans son message', () => {
    const ios = new Error('x');
    ios.stack = `Error: x
    at async ?anon_0_save (address at /var/containers/MySky.app/main.jsbundle:1:55)`;
    expect(cleanStack(ios)).toBe('?anon_0_save main.jsbundle:1:55');
    const wrapped = new AppError('saveFailed', 'échec', { cause: boom() });
    const r = buildReport(wrapped, 'save', false, context);
    expect(r.name).toBe('AppError.TypeError');
    expect(r.stack).toContain('saveNote index.android.bundle');
    expect(JSON.stringify(r)).not.toMatch(/Awa|secret/);
  });

  it('la même erreur n’est gardée qu’une fois, 20 au plus', () => {
    const one = buildReport(boom(), 'sync', false, context);
    expect(addReport([one], { ...one, id: 'autre' })).toHaveLength(1);
    let list = [one];
    for (let i = 0; i < 30; i++) list = addReport(list, { ...one, place: `p${i}` });
    expect(list).toHaveLength(MAX_REPORTS);
  });
});

describe('consentement et envoi', () => {
  const client = (rpc: jest.Mock) => ({ rpc }) as unknown as SupabaseClient;

  it('désactivé par défaut : rien n’est gardé ni envoyé', async () => {
    expect(errorReportsEnabled()).toBe(false);
    recordError(boom(), 'sync', true);
    expect(files.size).toBe(0);
    const rpc = jest.fn();
    expect(await sendErrorReports(client(rpc))).toBe(0);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('activé : gardé puis envoyé une fois ; un échec garde le rapport', async () => {
    setErrorReportsEnabled(true);
    recordError(boom(), 'sync', true);
    recordError(new AppError('network', 'hors ligne'), 'sync', false);
    const fail = jest.fn().mockResolvedValue({ error: { message: 'x' } });
    expect(await sendErrorReports(client(fail))).toBe(0);
    const ok = jest.fn().mockResolvedValue({ error: null });
    expect(await sendErrorReports(client(ok))).toBe(1);
    expect(ok.mock.calls[0][0]).toBe('mysky_report_errors');
    expect(JSON.stringify(ok.mock.calls[0][1])).not.toMatch(/Awa|secret/);
    expect(await sendErrorReports(client(ok))).toBe(0);
  });

  it('désactiver efface les rapports en attente, même pendant un envoi', async () => {
    setErrorReportsEnabled(true);
    recordError(boom(), 'sync', false);
    const rpc = jest.fn(async () => {
      setErrorReportsEnabled(false);
      return { error: null };
    });
    await sendErrorReports(client(rpc as unknown as jest.Mock));
    expect(errorReportsEnabled()).toBe(false);
  });

  it('fichier abîmé : pas d’erreur, le journal repart', () => {
    setErrorReportsEnabled(true);
    for (const k of files.keys()) files.set(k, '{cassé');
    recordError(boom(), 'sync', false);
    expect(stored()).toContain('TypeError');
  });
});
