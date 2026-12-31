import { execFileSync } from 'node:child_process';

it('la politique publiée (docs/) est la même que dans l’app (sinon : npm run privacy:build)', () => {
  expect(() =>
    execFileSync('node', ['scripts/build-privacy.mjs', '--check'], { stdio: 'pipe' }),
  ).not.toThrow();
});
