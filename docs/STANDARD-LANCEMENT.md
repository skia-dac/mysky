# Méthode de lancement de MySky

À suivre avant chaque version publiée. Écrite le 1er janvier 2027 à partir de cinq recherches (fiabilité, sécurité, stores, marché, qualité), puis corrigée par deux relectures qui ont rouvert les sources et le code. Les règles des stores changent : relis les pages citées avant de publier.

## Règles de travail

1. D'abord la perte de données et les fausses promesses, puis la sécurité, la loi, les stores, le confort.
2. Un problème est reproduit par un test, corrigé, et le test reste.
3. Le serveur ne répond « appliqué » et l'app ne dit « Sauvegardé » que si c'est vrai.
4. Ce que la politique de confidentialité promet, l'app le fait. Sinon, on change l'un des deux.
5. Le SQL du serveur d'abord, l'app ensuite. Une migration du téléphone publiée ne change plus jamais.
6. Ce que seul un vrai téléphone, un avocat ou le propriétaire peut confirmer n'est jamais coché depuis le code.

## Exigences

« Fait » = dans le code, avec un test. « Toi » = action du propriétaire (détail dans `CHECKLIST-LANCEMENT.md`).

### Fiabilité des données

| Exigence | Preuve | État |
|---|---|---|
| Deux téléphones qui envoient en même temps : aucune perte silencieuse | `npm run test:server:pg` | Fait |
| Panne passagère du serveur : la modification reste dans la file | `test:server:pg` | Fait |
| Champs différents modifiés sur deux téléphones : les deux gardés ; même champ : l'autre valeur gardée de côté | `engine.test.ts`, `launchFixes.test.ts` | Fait |
| Horloge fausse : l'heure est ramenée à celle du serveur | `engine.test.ts` | Fait |
| Champ ou table inconnus du serveur : jamais « appliqué », la file attend | `test:server`, `engine.test.ts` | Fait |
| App trop ancienne : le serveur peut demander la mise à jour | `test:server`, `runner.test.ts` | Fait |
| Colonne ajoutée par une mise à jour : reçue ensuite | `engine.test.ts` | Fait |
| Réseau bloqué : abandon après 30 s, reprise | `runner.test.ts` | Fait |
| « Sauvegardé » seulement si les fichiers sont partis aussi | `files.test.ts` | Fait |
| Copie locale relue avant d'effacer les anciennes ; base abîmée : retour à une copie | `backup/*.test.ts` | Fait, à voir sur téléphone |
| Effacer, restaurer ou changer de compte pendant une synchronisation : rien de l'ancien compte ne revient ; ce qui n'est pas envoyé est annoncé | `dataSafety.test.ts`, `useAfterSignIn.test.tsx` | Fait |
| « Revenir à une copie » avec un compte : ce qui revient reste, sur tous les téléphones | `restoreAccount.test.ts` | Fait |
| Un fichier qui n'aboutit pas ne bloque pas les autres | `files.test.ts` | Fait |
| Serveur remis à une date passée : les téléphones renvoient leurs données récentes | `serverEpoch.test.ts`, `test:server` | Fait, à essayer sur un projet |
| Argent : ni double compte, ni retrait au-delà de l'épargne | `dataSafety.test.ts`, `launchFixes.test.ts` | Fait |
| Copies du serveur et des fichiers, restauration essayée | `scripts/backup.mjs`, `EXPLOITATION.md` | Toi |

### Sécurité et vie privée

| Exigence | Preuve | État |
|---|---|---|
| Aucune donnée envoyée sans âge et, pour un mineur, sans accord d'un parent ; vérifié aussi par le serveur | `service.test.ts`, `test:server` | Fait |
| Humeur et poids : accord séparé, éteint par défaut | `healthSync.test.ts` | Fait |
| Mot de passe de 10 caractères, mots de passe courants refusés, ancien demandé avant un changement | `auth.test.ts`, `resetPassword.test.tsx` | Fait |
| Déconnecter les autres téléphones | `service.test.ts` | Fait |
| Exporter ses données ; tout effacer, cache compris | `export.test.ts`, `wipeAllData.test.ts` | Fait |
| 100 Mo de fichiers par compte, 500 modifications par envoi | `test:server` | Fait |
| Nouvelles clés Supabase pour supprimer un compte | test avec un faux Supabase | Fait, à essayer sur un projet |
| Écran masqué dans le sélecteur d'apps | `LockGate.test.tsx` | En partie : module natif à ajouter pour Android |
| Autorisation, hébergement hors du Cameroun, preuve de l'accord parental | avocat | Toi |

### Lancement

| Exigence | Preuve | État |
|---|---|---|
| Android 16 (API 36), pages de 16 Ko, code réduit (R8) | `nativeConfig.test.ts`, `check-16kb.mjs` | Prêt, à vérifier sur un vrai build |
| Production impossible sans clés ni région du serveur | `nativeConfig.test.ts` | Fait |
| Pages publiques : confidentialité et suppression du compte | `pages.yml` | Toi : région, fusion, GitHub Pages |
| Fiche du store FR et EN | `node scripts/check-store.mjs --release` | Textes prêts ; icône et captures manquent |
| Test fermé : 12 testeurs, 14 jours de suite | Play Console | Toi |
| Zones de toucher de 48, texte à 200 % pour le corps et les libellés | `touchAndText.test.tsx` | Fait, à voir sur téléphone |
| Plan d'incident, registre, copies, support | `EXPLOITATION.md` | Écrit, à compléter |
| Restore Credentials (avril 2027) | — | À étudier après le début du test fermé |

## Avant chaque version

1. `npm run check`, `npm run audit:prod`, `node scripts/build-privacy.mjs --check`, et `npm run test:server:pg` si le serveur change.
2. SQL rejoué, fonctions redéployées, puis seulement le build.
3. `check-16kb.mjs` sur le bundle, `CHECKLIST-APPAREIL.md` sur trois téléphones.
4. Diffusion progressive des mises à jour, et règle d'arrêt décidée avant (`EXPLOITATION.md`).

## Sources principales (lues le 1er janvier 2027)

- Google Play : [tests fermés](https://support.google.com/googleplay/android-developer/answer/14151465), [pays des vendeurs](https://support.google.com/googleplay/android-developer/answer/9306917), [exigences techniques](https://support.google.com/googleplay/android-developer/answer/17492799), [pages de 16 Ko](https://developer.android.com/guide/practices/page-sizes)
- Supabase : [mise en production](https://supabase.com/docs/guides/deployment/going-into-prod), [clés](https://supabase.com/docs/guides/api/api-keys), [copies](https://supabase.com/docs/guides/platform/backups)
- PostgreSQL : [transactions simultanées](https://www.postgresql.org/docs/current/transaction-iso.html)
- Mots de passe : [NIST 800-63B](https://pages.nist.gov/800-63-4/sp800-63b.html)
- Cameroun : [guide de la loi 2024/017](https://www.africadataprotection.org/Guide_mise_en_conformite_loi_cameroun_ADP.pdf) (guide, pas le texte officiel)
