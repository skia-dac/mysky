/**
 * Mots de passe trop faciles à deviner. Petite liste volontaire (pas de téléchargement, pas d'envoi) :
 * comparée sans majuscules et sans les chiffres ou signes ajoutés au début ou à la fin, donc
 * « motdepasse » couvre « MotDePasse123! ».
 */
const COMMON = new Set(
  `motdepasse monmotdepasse motdepass mdp password mypassword passwordpassword passw0rd p@ssw0rd p@ssword
  azerty azertyuiop azertyazerty qwerty qwertyuiop qwertyqwerty qwertz qsdfghjklm asdfghjkl wxcvbn zxcvbnm
  abcdef abcdefg abcdefgh abcdefghij abcdefghijkl abcabcabc
  bonjour bonjourbonjour salut soleil doudou loulou chouchou princesse jetaime jetaimemaman mamanjetaime
  mamanpapa papamaman monamour moncoeur jesus jesuschrist jesuismoi dieuestgrand dieumerci dieuestamour
  iloveyou iloveyouu letmein letmeinnow welcome welcomehome administrator administrateur admin changeme
  sunshine princess football footballeur basketball superman batman pokemon starwars dragon monkey master
  cameroun cameroon camerounais douala yaounde lionsindomptables samueletoo
  etudiant student universite university ecole secret supersecret whatever trustno computer ordinateur
  google facebook whatsapp instagram tiktok iphone samsung internet`.split(/\s+/),
);

/** Suites de chiffres du clavier, dans les deux sens. */
const DIGIT_RUNS = '01234567890123456789 98765432109876543210';

const edges = /^[^\p{L}]+|[^\p{L}]+$/gu;

export function isEasyPassword(password: string, email = ''): boolean {
  const p = password.trim().toLowerCase();
  // Un ou deux caractères répétés (« aaaaaaaaaa », « 1212121212 »), ou une suite de chiffres.
  if (new Set(p).size <= 2) return true;
  if (/^\d+$/.test(p) && DIGIT_RUNS.includes(p)) return true;
  if (COMMON.has(p) || COMMON.has(p.replace(edges, ''))) return true;
  // Le nom de l'app ou celui de l'adresse e-mail, avec presque rien autour.
  const name = email.trim().toLowerCase().split('@')[0] ?? '';
  return ['mysky', name].some(
    (word) =>
      word.length >= 3 &&
      p.includes(word) &&
      p
        .split(word)
        .join('')
        .replace(/[^\p{L}]/gu, '').length < 4,
  );
}
