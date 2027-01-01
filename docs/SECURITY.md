# Sécurité et qualité — règles de MySky

Ces règles s'appliquent à tout le code, qu'il soit écrit par une personne ou par une IA.
Plusieurs sont **vérifiées automatiquement** (ESLint, tests, CI) : le code qui ne les respecte pas est refusé.

## 1. Contrôles automatiques

| Contrôle | Commande | Ce qu'il empêche |
|---|---|---|
| Types TypeScript stricts (`strict`, `noUncheckedIndexedAccess`) | `npm run typecheck` | Valeurs `undefined` oubliées, erreurs de type |
| ESLint, 0 avertissement | `npm run lint` | Bugs courants (`==`, hooks mal utilisés), `eval`, `console.log`, couleurs en dur, imports internes d'un module |
| Formatage Prettier | `npm run format:check` | Code illisible ou incohérent |
| Tests Jest | `npm test` | Régressions : migrations de la base, contraste des couleurs, traductions FR/EN complètes (et clés utilisées existantes), messages d'erreur, **chaque écran affiché avec de vraies données** |
| Audit des dépendances | `npm run audit:prod` | Bibliothèques avec failles connues de niveau élevé ou critique |
| Diagnostic Expo | `npm run doctor` | Dépendances incompatibles avec le SDK |
| **Tout d'un coup** | `npm run check` | À lancer avant chaque commit |

La CI GitHub (`.github/workflows/ci.yml`) relance tout à chaque push et pull request.

## 2. Secrets et configuration

- Les variables `EXPO_PUBLIC_*` sont **incluses dans l'app** : n'importe qui peut les lire. Elles ne contiennent jamais de secret.
- **Jamais** une clé secrète de Supabase (`service_role` ou `sb_secret_…`), ni une clé d'API d'IA, dans l'app. Les appels qui demandent un secret passent par une Edge Function côté serveur.
- Les valeurs locales vont dans `.env.local`, qui n'est jamais commité (voir `.env.example`).
- La configuration est vérifiée au démarrage (`src/shared/config/env.ts`) : seules les URL `https://` sont acceptées.

## 3. Données de l'utilisateur

- **Serveur** : chaque table a la sécurité par ligne (RLS) activée, avec la règle `user_id = auth.uid()`. Aucune table sans RLS. Le schéma est généré depuis celui du téléphone et vérifié sur un vrai Postgres (`npm run test:server`) : un utilisateur ne peut ni lire ni modifier les lignes d'un autre.
- **Règle serveur (26 septembre 2026)** : les écritures passent **uniquement** par la fonction `mysky_push` (`security definer`) ; le rôle `authenticated` n'a que `grant select` sur les tables (plus d'`insert`, `update` ni `delete` directs), la lecture reste filtrée par RLS. Après une mise à jour du dépôt, rejouer `supabase/migrations/20260924000000_mysky.sql` sur le projet.
- **Écritures serveur** : uniquement par la fonction `mysky_push` (liste blanche des tables, versions pour détecter les conflits, identifiant de modification pour ne jamais appliquer deux fois la même, purgé après 30 jours). Les utilisateurs n'ont que le droit de lecture sur les tables : la fonction est `security definer` et limite chaque lecture et écriture à `user_id = auth.uid()`. Un verrou par compte traite les envois un par un : deux téléphones qui modifient la même version en même temps donnent un conflit, jamais une perte silencieuse (`npm run test:server:pg`, deux connexions sur un vrai Postgres). Une modification invalide est rejetée seule (`rejected`) sans bloquer les autres ; le téléphone la garde dans l'écran « Conflits de synchronisation », où l'utilisateur restaure sa version ou l'ignore.
- **Le SQL d'abord, l'app ensuite** : à chaque version, relancer le fichier SQL en production **avant** de publier l'app (`docs/GUIDE-SUPABASE.md`, étape 2). Une table ou une colonne inconnue du serveur renvoie `unsupported` : le téléphone garde la modification au lieu de croire qu'elle est enregistrée. Ne jamais supprimer ni renommer une colonne du serveur ; une nouvelle colonne a une valeur par défaut ou accepte NULL.
- **Erreurs de tout l'appel** (le téléphone garde toute sa file) : `MSK26` = protocole de l'app plus ancien que `MIN_PUSH_PROTOCOL` ; `MSK27` = aucun accord enregistré ; plus de 500 modifications ; panne passagère du serveur (interblocage, arrêt, ressources), jamais transformée en `rejected`.
- **Accord vérifié par le serveur** : `mysky_has_consent()` lit l'accord dans `auth.users` (même règle que `hasConsent()`, §4n), pas dans le jeton qui peut être périmé. Sans accord, ni ligne ni fichier n'est accepté ; lire et supprimer ses fichiers reste possible. Limite connue : l'utilisateur peut modifier lui-même cette valeur, c'est sa déclaration. Augmenter `CONSENT_VERSION` puis relancer le SQL arrête la synchronisation des versions de l'app qui ne connaissent pas le nouveau texte.
- **Horloge du téléphone** : `updated_at` au-delà de 5 minutes dans le futur est ramené à l'heure du serveur ; un conflit renvoie aussi cette heure (`server_now`).
- **Fonctions `security definer`** : toujours `set search_path = ''` et des noms complets (`public.…`), vérifié par `npm run test:server`.
- **Fichiers** : bucket privé `mysky-files` (25 Mo max par fichier, 100 Mo par compte), chaque utilisateur limité à son dossier `<id>/`. Le total est vérifié avant chaque envoi : le dernier fichier, ou plusieurs envois simultanés, peuvent le dépasser un peu.
- **Suppression du compte** : fonction serveur `delete-account` : fichiers puis compte, les lignes partent en cascade. Elle vérifie le jeton de l'utilisateur et utilise la clé secrète côté serveur uniquement (`SUPABASE_SECRET_KEYS`, clé `default`, sinon l'ancienne `service_role`).
- **Adresses de retour** : en production, seulement `mysky://auth/callback` et `mysky://auth/reset`. Les adresses `exp://**` (Expo Go) n'existent que sur le projet d'essai.
- **Téléphone** : la session de connexion est stockée avec `expo-secure-store` (trousseau iOS / keystore Android, accessible après le premier déverrouillage, jamais copiée sur un autre appareil), découpée en morceaux, jamais en clair. Les morceaux d'une nouvelle session sont écrits avant le compteur (`.n`), écrit en dernier : une écriture interrompue garde l'ancienne session.
- **Mots de passe** : 10 caractères minimum pour un nouveau (un ancien, plus court, ouvre toujours le compte), aucun type de caractère imposé, refus d'une petite liste de mots de passe courants, du nom de l'app et de celui de l'adresse e-mail (`commonPasswords.ts`). Gérés par Supabase Auth, jamais stockés par l'app. Le tableau de bord Supabase doit avoir les mêmes réglages : minimum 10, aucun caractère obligatoire.
- **Changer le mot de passe** depuis le Compte : l'ancien est demandé (s'il y en a un), et vérifié par une connexion avant le changement. Jamais après un lien « mot de passe oublié » accepté, ni pour un compte Google ou Apple seul. Cette vérification est faite par l'app : pour que le serveur l'exige aussi, activer le réglage Supabase « Require current password », seulement après avoir testé que « mot de passe oublié » marche encore.
- **Autres appareils** : déconnectés après un changement de mot de passe, ou par le bouton du Compte (`signOut({ scope: 'others' })`). Leur jeton d'accès reste valable jusqu'à son expiration (une heure par défaut) et les données déjà sur ces appareils n'y sont pas effacées : l'app le dit.
- **Sauvegarde Android** : `allowBackup: false` désactive la sauvegarde automatique dans le cloud. **Cela n'empêche pas le transfert direct d'un téléphone à l'autre** sur certains téléphones Android 12 et plus : la base locale peut alors être copiée sur le nouveau téléphone de l'utilisateur. Pour l'exclure, il faudrait des règles `dataExtractionRules` (config plugin et nouveau build) ; pas fait.
- **Base locale non chiffrée par l'app (décision du 1er janvier 2027, version 1.0)** : pas de SQLCipher. La base est dans l'espace privé de l'app, et la protection au repos est celle du système, avec le code du téléphone. Ce que cela ne couvre pas : un téléphone rooté ou jailbreaké, ou déjà déverrouillé dans d'autres mains. Pourquoi pas maintenant : migration risquée des bases existantes, clé à ne jamais perdre (sinon toutes les données sans compte sont perdues), nouveau build natif. À revoir si l'app garde des données plus sensibles ou si un audit le demande.
- **Requêtes SQL** : toujours avec des paramètres (`db.runAsync('… WHERE id = ?', [id])`), jamais en collant du texte (risque d'injection SQL).
- **Journaux** : passer par `src/shared/logger.ts`. Aucune donnée personnelle (contenu de note, email, mot de passe) dans les logs. En production, rien n'est affiché.
- **Suppression du compte** : supprime les données du serveur et les fichiers, pas seulement la session (obligatoire sur l'App Store).
- **Données minimales** : on ne demande que ce qui est utile à l'étudiant.

## 4. Ne jamais perdre de données

- Toute action est d'abord enregistrée sur le téléphone, puis synchronisée (architecture §7).
- Les migrations de la base locale sont appliquées une par une, chacune dans une transaction : si l'une échoue, rien n'est à moitié appliqué.
- Si la base du téléphone vient d'une version plus récente de l'app, on ne la modifie pas.
- Une migration publiée n'est **jamais** modifiée : on en ajoute une nouvelle.

## 4b. Notifications

- Programmées **sur le téléphone** (aucun serveur, aucune donnée envoyée). Reprogrammées à chaque changement de données, au retour de l'app, et limitées à 60 (limite iOS : 64).
- Le contenu d'une notification contient seulement la matière, l'heure et le titre de l'élément : pas de description ni de note.
- Les données attachées à une notification sont vérifiées (`readResponse`) avant d'ouvrir un écran.

## 4c. Pièces jointes

- Copiées dans le dossier privé de l'app (`Paths.document/attachments/<note>/`), inaccessible aux autres apps. Le chemin stocké est **relatif** (le chemin absolu change à chaque mise à jour iOS).
- Taille maximale : 25 Mo par fichier. Le nom d'origine est gardé pour l'affichage seulement ; le fichier est renommé avec un identifiant.
- Supprimer une note ou une pièce jointe supprime aussi le fichier local.

## 4d. Même application sur iPhone et Android

- Les écrans n'ont **aucun code spécifique à une plateforme** : un test (`src/shared/platformGuard.test.ts`) refuse `Platform.OS`, `Alert.alert` et les options iOS-only en dehors de `src/shared/ui/` et `src/modules/platform/`.
- Les menus à choix multiples utilisent `ChoiceSheet` (identique partout) et non la boîte native, qui limite Android à 3 boutons.
- Les champs date/heure affichent le même bouton partout ; seul le sélecteur qui s'ouvre est natif (fenêtre iPhone, boîte Android).
- Onglets, polices, couleurs, icônes (Feather), cartes et formulaires sont dessinés par l'app, pas par le système : même rendu sur les deux.
- Les seules différences volontaires : la barre d'état, le clavier et le geste retour, gérés par le système de chaque téléphone.

## 4e. Sauvegarde locale et suppression des données

- **Sauvegarde automatique** : une fois par jour (à l'ouverture ou au retour de l'app), toute la base est copiée en JSON dans `Paths.document/backups/` (dossier privé de l'app, non partagé, non inclus dans la sauvegarde Android désactivée). Les 7 dernières sont gardées. Les fichiers des pièces jointes ne sont **pas** inclus (trop volumineux) : seule leur fiche l'est. Avant d'écrire, `PRAGMA quick_check` : base abîmée = rien n'est écrit ni supprimé, et l'app le dit. La lecture se fait dans une seule transaction ; le fichier est écrit à part (`mysky.tmp`), relu et compté, puis renommé ; les anciennes copies ne sont supprimées qu'après.
- **Restauration** : le fichier est vérifié (format, version) avant tout ; une sauvegarde d'une version plus récente de l'app est refusée. La restauration remplace tout dans **une seule transaction** : en cas d'erreur, rien ne change. L'utilisateur confirme avant. Les clés étrangères ne sont pas vérifiées dans une transaction exclusive (nouvelle connexion d'expo-sqlite) : le nombre de lignes sans parent est compté ensuite (`logForeignKeyOrphans`).
- **Restauration et synchronisation** : les curseurs de réception (`sync_cursor:*`) ne sont **pas** restaurés ; la synchronisation suivante relit tout le compte (même version ignorée, modification locale en attente gardée). Une sauvegarde partielle ou ancienne ne peut donc pas laisser des lignes du compte jamais redemandées.
- **Partage d'un fichier** : retiré de l'écran le 8 novembre 2026 (décision produit : la sauvegarde, c'est le compte). Seules les copies du téléphone se restaurent. Le code (`shareBackup`, `pickBackupFile`, `readBackup`) reste, testé ; s'il revient, le fichier contient toutes les données en clair et l'app doit le dire avant de partager.
- **Exporter mes données** (Réglages › Mes données) : fichier JSON lisible, pour le droit à la portabilité. Ce n'est pas une sauvegarde : ni import, ni réglages (`app_settings`), ni tables `sync_*`, ni fichiers joints. Il contient aussi les lignes supprimées encore gardées. Un avertissement précède le partage.
- **Base abîmée** : si SQLite annonce un fichier abîmé à l'ouverture (jamais pour une base plus récente que l'app), un écran de secours propose de repartir de la dernière copie. `mysky.db`, `-wal` et `-shm` sont déplacés ensemble dans `Paths.document/damaged/`, gardés jusqu'à « Supprimer toutes mes données ».
- **Cache** : les fichiers laissés par un partage ou un sélecteur sont effacés au lancement suivant ; « Supprimer toutes mes données » vide tout le cache.
- **Sauvegarde sur le compte** : avec un compte, la synchronisation (§3) est la sauvegarde ; « Sauvegarder maintenant » (Réglages › Mes données) la lance tout de suite, et n'envoie jamais les données d'un autre compte présentes sur le téléphone. Sans compte, l'app dit que les données ne sont que sur ce téléphone ; la carte « Crée un compte » d'Aujourd'hui est locale (aucune notification, aucun envoi).
- **Supprimer toutes mes données** : double confirmation, puis base vidée (réglages compris), pièces jointes et sauvegardes effacées, rappels annulés ; l'app repart au premier lancement. Avec un compte connecté, les modifications en attente sont d'abord envoyées ; s'il en reste, l'utilisateur choisit de réessayer ou de les perdre. Puis il est déconnecté : le compte et ses données restent sur le serveur (pour les supprimer : « Supprimer mon compte »).

## 4f. Verrouillage, export et partage

- **Verrouillage de l'app** : utilise Face ID / Touch ID / le code du téléphone (`expo-local-authentication`), jamais un mot de passe propre à l'app (rien à stocker). L'écran de verrouillage est opaque ; il revient après 30 s en arrière-plan. Le réglage ne s'active que si le téléphone a une biométrie ou un code configuré.
- **Sélecteur d'apps** : verrou activé, un cache uni recouvre l'app dès qu'elle quitte le premier plan (`PrivacyCover`). Sur iPhone il passe au-dessus des fenêtres ouvertes. Sur Android c'est « au mieux » : la vignette peut être prise avant, et une fenêtre ouverte (menu du bas) reste devant. Il n'empêche pas les captures d'écran. **Reste à faire** : le module natif `expo-screen-capture` (nouveau build), avec `preventScreenCaptureAsync` sur Android quand le verrou est actif (bloque aussi les captures d'écran : à dire dans le réglage) et `enableAppSwitcherProtectionAsync` sur iPhone, puis un essai sur de vrais téléphones.
- **Export .ics et PDF** : fichiers écrits dans le **cache** de l'app puis passés à la feuille de partage du système ; l'utilisateur choisit où ils vont. Tout le texte est échappé (RFC 5545 pour l'ics, HTML pour le PDF) ; aucune ressource externe dans le PDF.
- **Alarmes exactes (Android)** : `SCHEDULE_EXACT_ALARM` est déclarée pour que les rappels sonnent à l'heure. Android ne la donne pas d'office : l'utilisateur l'active lui-même (« Alarmes et rappels »), sinon les rappels restent approximatifs.
- **Sessions de révision** : seuls la matière, l'heure de début/fin et la durée sont enregistrés. Le mode focus ne touche qu'aux notifications de l'app, jamais aux réglages du téléphone.

## 4g. Widgets

- Les widgets reçoivent uniquement des **textes déjà calculés** (titres de cours, heures, salles, titres de tâches) ; aucun accès à la base, aux notes ni aux pièces jointes. Sur iPhone les données vivent dans le groupe d'apps `group.com.skiadac.mysky`, sur Android dans `widget-snapshot.json` (données) et `widget-config.json` (matière choisie par widget) du dossier privé de l'app. La Live Activity « Révision » n'affiche que la matière et l'heure de fin.
- Le contenu d'un widget est visible sur l'écran d'accueil et l'écran verrouillé : il n'affiche jamais de description ni de contenu de note.

## 4h. Habitudes

- Les habitudes et leur journal restent sur le téléphone (tables `habits`, `habit_logs`, avec `SYNC_COLUMNS` pour la phase 2), sont incluses dans la sauvegarde locale et effacées par « Supprimer toutes mes données ».
- La raison d'un jour manqué est **facultative** et limitée à 200 caractères. Elle n'apparaît ni dans les notifications ni dans les widgets.
- Supprimer une habitude supprime aussi son historique, après confirmation.

## 4i. Politique de confidentialité

- Texte unique en français et en anglais : `docs/PRIVACY_POLICY.md`, affiché dans l’app (Réglages › Confidentialité › Politique de confidentialité, clés `privacy.*`) et publié en page web pour l’App Store et Google Play.
- Elle décrit l’app telle qu’elle est : sans compte, rien ne quitte le téléphone ; avec un compte (facultatif), les données sont synchronisées chez Supabase. Les réponses « App Privacy » / « Data safety » sont dans `docs/PRIVACY_POLICY.md`. **À mettre à jour** avant l’import par IA, et renseigner la région du serveur (`src/shared/legal.ts`).
- Cadre légal : loi n° 2024/017 du 23 décembre 2024 relative à la protection des données à caractère personnel au Cameroun (en vigueur depuis le 23 juin 2026). Avec les comptes, prévoir le registre des traitements, les formalités auprès de l’Autorité de protection des données et, si le serveur est hors du Cameroun, l’autorisation de transfert.

## 4j. Plan de révision, humeur, gestes

- Le plan de révision est **calculé sur le téléphone** (aucune IA, aucun envoi) et rien n'est enregistré avant que l'étudiant valide la proposition.
- Le journal d'humeur est facultatif ; la note du jour (500 caractères max) n'apparaît ni dans les notifications ni dans les widgets. Il est inclus dans la sauvegarde locale, dans la synchronisation seulement avec l'accord séparé (§4n), et effacé par « Supprimer toutes mes données ».
- Glisser pour terminer ou reporter n'efface rien ; supprimer une révision demande confirmation. Déplacer un cours dans la vue heures demande confirmation et ne touche que cette séance.
- Les nouvelles tables (`work_subtasks`, `revision_blocks`, `mood_logs`) ont les `SYNC_COLUMNS`, passent par l'outbox et sont protégées par RLS côté serveur comme les autres.

## 4k. Argent

- Aucune connexion à une banque ou à un compte Mobile Money, aucune lecture de SMS : tout est saisi par l'étudiant.
- Montants en entiers (plus petite unité de la monnaie), jamais en nombres à virgule ; validation zod (montant > 0, 3 rappels au maximum).
- Tables `money_*` avec `SYNC_COLUMNS`, outbox, sauvegarde locale, « Supprimer toutes mes données », et RLS côté serveur comme les autres.
- Les widgets et l'écran verrouillé peuvent montrer des montants : option « Masquer les montants dans les widgets » (•••). Les notifications montrent le nom de la charge et son montant, jamais les notes.
- Supprimer une opération, une charge, un objectif, un prêt ou une catégorie demande confirmation ; supprimer une catégorie range ses opérations dans « Autre » ; supprimer une charge garde les paiements déjà notés.

## 4l. Retours des utilisateurs (« Donner mon avis »)

- **Téléphone** : table locale `feedback` (migration 17), **hors synchronisation** (ni `SYNCED_TABLES`, ni outbox) et **hors sauvegarde** (`LOCAL_ONLY_TABLES`, un retour n'est pas une donnée à restaurer ailleurs) ; vidée par « Supprimer toutes mes données ». Capture copiée dans `attachments/feedback/` (jamais envoyée par la synchronisation des fichiers), effacée une fois le retour envoyé ou supprimé.
- **Contenu envoyé** : type, partie, message, « bloquant », e-mail de contact **seulement s'il est saisi**, version de l'app, système, langue, et depuis l'`ErrorBoundary` le **nom** de l'erreur (`TypeError`), jamais son message ni une donnée. `device_ref` = identifiant aléatoire créé une fois dans `app_settings`, jamais un identifiant matériel.
- **Serveur** : `public.feedback` avec RLS activée **sans aucune policy** et tous les droits retirés à `anon` / `authenticated` : personne ne lit depuis l'app. Écriture seule par `mysky_submit_feedback` (`security definer`, `search_path = ''`) qui revalide chaque champ, pose `user_id = auth.uid()` (null sans compte, jamais fourni par le téléphone), refuse au-delà de **5 retours par heure** par compte (ou par `device_ref` sans compte) et ignore un id déjà reçu (renvoi après coupure). Limite connue : sans compte, un `device_ref` peut être changé ; la fonction reste bornée (taille des champs) et ne donne accès à rien.
- **Captures** : bucket privé `mysky-feedback` (5 Mo, images seulement), dépôt par un compte connecté dans son dossier `<uid>/` uniquement, **aucune lecture**. Sans compte, la capture n'est pas envoyée (dit à l'écran).
- **Suppression du compte** : les captures sont supprimées du bucket par `delete-account` ; la ligne serveur reste, `user_id` passe à null (`on delete set null`) et un déclencheur efface `screenshot_path` (il contient l'id du compte) ; conservation jusqu'à traitement, 12 mois au plus (politique de confidentialité, section « Donner mon avis »). Les lignes trop vieilles partent à chaque nouveau retour ; les captures, chaque nuit, par la fonction `purge-feedback` (appelée par Supabase Cron avec un secret dédié, `PURGE_SECRET`).
- **Sans serveur configuré** : repli `mailto:` vers l'adresse de contact publique ; rien n'est envoyé sans l'action de l'utilisateur dans sa messagerie.
- **Erreurs** : codes courts gardés localement (`network`, `rate_limited`…), messages traduits à l'écran, jamais de message technique.

## 4m. Rapports d'erreur

- **Désactivés par défaut** (Réglages › Confidentialité). Le consentement est l'existence du fichier privé `error-reports.json` : sans lui, rien n'est gardé ni envoyé. Désactiver ou « Supprimer toutes mes données » l'efface. Hors sauvegarde et hors synchronisation.
- **Contenu** : type de l'erreur, endroit, positions dans le code, version, système, date. **Jamais le message** de l'erreur, qui peut contenir un texte de l'utilisateur.
- **Serveur** : `public.error_reports`, sans `user_id`, RLS sans aucune policy, écriture seule par `mysky_report_errors` (20 par envoi, 60 par jour et par identifiant aléatoire, effacés après 90 jours, au prochain envoi). Limite connue : l'identifiant peut être changé, comme `device_ref` (§4l).
- **Limite** : seules les erreurs JavaScript sont vues. Plantages natifs : Android vitals et Xcode Organizer (`docs/CHECKLIST-LANCEMENT.md`).

## 4n. Âge et accord

- Aucun compte ne synchronise sans accord enregistré (`user_metadata` : version, date, tranche d'âge, nom du parent pour un mineur). Règle unique : `hasConsent()` ; appliquée par `AccountGate`, `useAfterSignIn` et l'inscription.
- Google / Apple : le compte existe avant la question ; la page Compte la pose et rien n'est envoyé avant la réponse.
- Limite connue : c'est une déclaration, pas une vérification d'identité.
- **Humeur, énergie, poids : accord séparé** (`health_sync` dans `user_metadata`, éteint par défaut, date dans `health_sync_at`), demandé à part à l'inscription et modifiable dans Compte ; pour un mineur, le texte s'adresse au parent. Concerne la table `mood_logs` et les colonnes `weight_kg` et `note` de `habit_checkpoints`. Règle unique : `src/modules/platform/sync/healthSync.ts`, placé entre le moteur et le serveur.
  - Éteint : rien ne part, une ligne reçue n'écrase jamais ces valeurs, elles ne comptent pas comme « à envoyer », et l'app prévient avant d'effacer le téléphone.
  - Le choix est relu sur le serveur avant chaque synchronisation ; illisible, rien n'est synchronisé.
  - Accord retiré : les valeurs sont remplacées par du vide sur le serveur (la ligne reste, avec son identifiant et ses dates techniques) ; les téléphones gardent les leurs. Les sauvegardes de l'hébergeur suivent leur propre durée.
  - Un compte créé avant cette règle n'a pas de choix enregistré : rien de nouveau ne part, mais ce qu'il avait déjà envoyé reste sur le serveur jusqu'à un choix explicite (activer puis désactiver) ou la suppression du compte.
  - La durée des séances de sport (`habit_logs.duration_minutes`) et les raisons d'habitudes manquées restent synchronisées avec l'accord général.

## 5. Erreurs

- L'utilisateur ne voit jamais un message technique (« Error 500 »). `userMessageKey()` transforme toute erreur en message clair et traduit.
- Si un écran plante, l'`ErrorBoundary` de `src/app/_layout.tsx` affiche un message, un bouton « Réessayer » et « Signaler ce problème » (§4l).

## 6. Alertes de sécurité connues et acceptées

Au 31 décembre 2026 (Expo SDK 57.0.32, après `npx expo install --fix` et `npm audit fix` sans `--force`), `npm audit --omit=dev` ne signale plus que des alertes faibles et modérées, **plus deux chaînes de niveau élevé** acceptées temporairement :

| Paquet | Pourquoi c'est accepté |
|---|---|
| `decode-uri-component@0.2` (via `expo-router@57` → `query-string@7`) — advisories **GHSA-vcc3-ghjq-m6fr** et **GHSA-qr28-fpjm-wq7f** (élevé) | Risque de lenteur (déni de service) sur un lien profond mal formé, sur le seul téléphone qui l'ouvre ; aucune donnée exposée. La version corrigée (`0.5.1`) est un module ESM que `query-string@7` charge avec `require` : un `overrides` a été essayé et casse Node et Jest (`decodeComponent is not a function`, `Unexpected token 'export'`). La correction arrive avec `expo-router` 58. |
| `css-select@5`, `domutils@3` (via `react-native-svg@15`) — advisories **GHSA-42h4-gpjh-8xhf** et **GHSA-67qx-9g9r-35qr** (élevé) | Lenteur (déni de service) en analysant un document très imbriqué. Ce code ne sert qu'à `react-native-svg/css` (SVG avec feuille de style), que MySky n'utilise pas : il est **absent du bundle** (vérifié le 31 décembre 2026) et ESLint interdit cet import. La correction (`domutils` 4.1) est un module ESM, que `react-native-svg` 15.16.2 (dernière version) ne prend pas encore. |
| `glob`, `minimatch` (via `@expo/fingerprint`, outils Expo) ; `deepmerge` (via Jest) | Modérés ou faibles, utilisés uniquement par les outils de construction ou de test, pas dans l'app installée. |

`npm run audit:prod` lance `scripts/audit-prod.mjs` : il lit `npm audit --omit=dev --json`, ignore **uniquement** les quatre advisories ci-dessus et les alertes qui n'existent qu'à cause d'elles (`query-string`, `expo-router`, `css-select`), et **échoue sur toute autre faille élevée ou critique**. La CI reste donc bloquante au niveau élevé.

**À retirer au passage au SDK 58** : supprimer les deux identifiants `decode-uri-component` de `IGNORED` dans `scripts/audit-prod.mjs` (ou revenir à `npm audit --omit=dev --audit-level=high`) et mettre à jour ce tableau.

`npm audit fix --force` n'est **pas** une solution : il installerait des versions d'Expo incompatibles. On met à jour avec `npx expo install --fix` à chaque nouveau SDK.

## 7. Permissions du téléphone

- Appareil photo et photos : pièces jointes, photo de profil et photos de progression, demandées au moment de l'usage.
- **Micro retiré** : `expo-image-picker` est configuré avec `microphonePermission: false` (`app.json`) ; l'app n'enregistre jamais de son.
- Notifications locales, biométrie (verrouillage facultatif). Aucune localisation, aucun contact, aucun SMS.
