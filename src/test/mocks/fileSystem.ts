/**
 * Système de fichiers en mémoire, à la place d'expo-file-system. Tests uniquement :
 * `jest.mock('expo-file-system', () => jest.requireActual('@/test/mocks/fileSystem'))`.
 * `__files` : contenu par URI. `__fail` : URI dont le déplacement, l'écriture ou la suppression échoue.
 */
export const __files = new Map<string, string>();
export const __fail = new Set<string>();

const join = (parts: unknown[]) =>
  parts
    .map((p) => (typeof p === 'string' ? p : (p as { uri: string }).uri))
    .join('/')
    .replace(/([^/:])\/{2,}/g, '$1/');

const check = (uri: string) => {
  if (__fail.has(uri)) throw new Error(`refusé : ${uri}`);
};

class Entry {
  uri: string;
  constructor(...parts: unknown[]) {
    this.uri = join(parts);
  }
  get name() {
    return this.uri.split('/').pop() ?? '';
  }
}

export class File extends Entry {
  get exists() {
    return __files.has(this.uri);
  }
  get size() {
    return __files.get(this.uri)?.length ?? null;
  }
  create() {
    this.write('');
  }
  write(text: string) {
    check(this.uri);
    __files.set(this.uri, text);
  }
  textSync() {
    const t = __files.get(this.uri);
    if (t === undefined) throw new Error('ENOENT');
    return t;
  }
  async text() {
    return this.textSync();
  }
  moveSync(target: File) {
    check(this.uri);
    if (__files.has(target.uri)) throw new Error('EEXIST');
    __files.set(target.uri, this.textSync());
    __files.delete(this.uri);
    this.uri = target.uri;
  }
  rename(name: string) {
    this.moveSync(new File(this.uri.slice(0, this.uri.lastIndexOf('/')), name));
  }
  delete() {
    check(this.uri);
    if (!__files.delete(this.uri)) throw new Error('ENOENT');
  }
}

export class Directory extends Entry {
  create() {}
  get exists() {
    return [...__files.keys()].some((k) => k.startsWith(`${this.uri}/`));
  }
  list(): (File | Directory)[] {
    const names = new Map<string, boolean>();
    for (const k of __files.keys()) {
      if (!k.startsWith(`${this.uri}/`)) continue;
      const [name, ...rest] = k.slice(this.uri.length + 1).split('/');
      names.set(name!, rest.length > 0);
    }
    return [...names].map(([name, isDir]) => new (isDir ? Directory : File)(this, name));
  }
  delete() {
    check(this.uri);
    for (const k of [...__files.keys()]) if (k.startsWith(`${this.uri}/`)) __files.delete(k);
  }
}

export const Paths = {
  document: new Directory('file:///doc'),
  cache: new Directory('file:///cache'),
};
