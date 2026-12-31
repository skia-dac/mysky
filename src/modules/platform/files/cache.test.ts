jest.mock('expo-file-system', () => jest.requireActual('@/test/mocks/fileSystem'));

const fs = jest.requireMock<typeof import('@/test/mocks/fileSystem')>('expo-file-system');
const { clearCache, clearSharedLeftovers } =
  jest.requireActual<typeof import('./cache')>('./cache');

const personal = [
  'mysky-export-2027-01-01.json',
  'Ma-note.pdf',
  'DocumentPicker/a/cv.docx',
  'Print/x.pdf',
];
const technical = ['ExponentAsset-1.ttf', 'http-cache/data'];
const fill = () => {
  fs.__files.clear();
  fs.__fail.clear();
  for (const name of [...personal, ...technical]) fs.__files.set(`file:///cache/${name}`, 'x');
  fs.__files.set('file:///doc/attachments/a.pdf', 'x');
};
const left = () => [...fs.__files.keys()].map((k) => k.replace('file:///', '')).sort();

beforeEach(fill);

describe('cache', () => {
  it('au lancement : efface les fichiers personnels, une seule fois', () => {
    clearSharedLeftovers();
    expect(left()).toEqual(['doc/attachments/a.pdf', ...technical.map((n) => `cache/${n}`)].sort());
    // Retour dans l'app après un partage : l'autre app lit peut-être encore le fichier.
    fill();
    clearSharedLeftovers();
    expect(left()).toHaveLength(personal.length + technical.length + 1);
  });

  it('suppression totale : tout part, même si un élément résiste', () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    fs.__fail.add('file:///cache/mysky-export-2027-01-01.json');
    clearCache();
    expect(left()).toEqual(['cache/mysky-export-2027-01-01.json', 'doc/attachments/a.pdf']);
  });
});
