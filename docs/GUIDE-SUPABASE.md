# Guide : brancher MySky sur Supabase (Windows, PowerShell)

Ce guide met en service les **comptes** et la **sauvegarde sur le compte** (synchronisation).
Sans lui, l'app marche sans compte : tout reste sur le téléphone, et l'écran Réglages › Mes données
le dit (« Les comptes ne sont pas encore disponibles dans cette version »).

Durée : 30 à 45 minutes. Il faut seulement un navigateur, PowerShell et le dépôt MySky sur ton PC.

> **Règle d'or.** L'app n'utilise que **l'URL du projet** et la **clé publique**
> (« publishable » ou « anon »). Ne copie **jamais** la clé `service_role` (ou « secret ») dans
> `.env.local`, dans le code ou dans une variable `EXPO_PUBLIC_*` : ces variables sont lisibles par
> n'importe qui dans l'app installée (voir `docs/SECURITY.md` §2).

---

## 1. Créer le projet

1. Va sur <https://supabase.com>, crée un compte (ou connecte-toi), puis **New project**.
2. **Name** : `mysky` (ou `mysky-test` pour un projet d'essai).
3. **Database Password** : clique sur **Generate a password** et range-le dans ton gestionnaire de
   mots de passe. L'app n'en a pas besoin, mais toi oui pour administrer la base.
4. **Region** : choisis une région **en Europe**, la plus proche du Cameroun. Prends
   **West EU (Paris)** si elle est proposée, sinon **Central EU (Frankfurt)**.
   - La région **ne peut plus changer** ensuite.
   - Note-la : elle doit apparaître dans la politique de confidentialité. Mets son nom dans
     `src/shared/legal.ts`, champ `serverRegion` (par exemple `'Union européenne (Paris, France)'`).
     Les données sortent du Cameroun : voir `docs/SECURITY.md` §4i (autorisation de transfert).
5. Clique sur **Create new project** et attends 1 à 2 minutes que le projet soit prêt.

## 2. Créer les tables (SQL Editor)

1. Dans le menu de gauche : **SQL Editor** › **New query**.
2. Sur ton PC, ouvre le fichier `supabase\migrations\20260924000000_mysky.sql` du dépôt.
   Pour le copier d'un coup dans le presse-papiers, depuis le dossier du dépôt dans PowerShell :

   ```powershell
   Get-Content -Raw -Encoding UTF8 .\supabase\migrations\20260924000000_mysky.sql | Set-Clipboard
   ```

3. Colle tout dans l'éditeur (Ctrl+V), puis clique sur **Run**. Le message attendu est
   « Success. No rows returned ».
4. Vérifie dans **Table Editor** : tu dois voir les tables `subjects`, `notes`, `tasks`,
   `money_transactions`, `sync_mutations`, `feedback`… Chacune a un cadenas vert (RLS activée).

Ce que fait ce fichier, pour information :

- les tables (une par type de donnée), toutes protégées par la sécurité par ligne
  (`user_id = auth.uid()` : chacun ne voit que ses lignes) ;
- la fonction `mysky_push` : la **seule** façon d'écrire depuis l'app (les utilisateurs n'ont que
  le droit de lecture sur les tables) ;
- la fonction `mysky_submit_feedback` (« Donner mon avis ») ;
- **les deux buckets de fichiers**, il n'y a donc rien à créer à la main dans **Storage** :
  - `mysky-files`, privé, 25 Mo par fichier : pièces jointes et photo de profil, chacun dans son
    dossier `<id utilisateur>/` ;
  - `mysky-feedback`, privé, 5 Mo, images seulement : captures jointes aux retours.

  Vérifie dans **Storage** que les deux buckets existent et sont marqués « Private ».

Le fichier peut être relancé sans risque (il est idempotent). **Après chaque mise à jour du dépôt
qui le modifie, relance-le en entier** de la même façon.

> **Règle : le SQL d'abord, l'app ensuite.** À chaque version, relance ce fichier (et redéploie la
> fonction de l'étape 3 si elle a changé) **avant** de publier l'app.
>
> - Dans le bon ordre, les anciennes versions de l'app continuent de marcher.
> - Dans le mauvais ordre, la nouvelle app envoie des données que le serveur ne connaît pas encore.
>   Rien n'est perdu : elles attendent sur le téléphone jusqu'à ce que le SQL soit relancé. Mais elles
>   ne sont ni sauvegardées ni visibles sur un autre téléphone pendant ce temps.
> - Ne supprime et ne renomme jamais une table ou une colonne du serveur : d'anciennes versions de
>   l'app s'en servent encore.

Limites posées par ce fichier : 100 Mo de fichiers par compte, 500 modifications par envoi (l'app en
envoie 100), et aucun envoi tant que l'accord du compte (âge, parent) n'est pas enregistré.

## 3. Déployer la fonction « Supprimer mon compte »

Le bouton « Supprimer mon compte » appelle la fonction serveur `delete-account`. Elle utilise la clé
secrète du projet **côté serveur uniquement** (Supabase la lui fournit, tu n'as rien à copier).

Dans PowerShell, depuis le dossier du dépôt :

```powershell
npx supabase login
npx supabase functions deploy delete-account --project-ref TON_REF_DE_PROJET
```

`TON_REF_DE_PROJET` est l'identifiant du projet : la partie avant `.supabase.co` dans l'URL du
projet (étape 5), par exemple `abcdefghijklmnop`. `npx supabase login` ouvre le navigateur pour te
connecter. À la fin, la fonction apparaît dans **Edge Functions**.

**Nouvelles et anciennes clés.** Supabase remplace les clés `anon` et `service_role` par des clés
`sb_publishable_…` et `sb_secret_…` (fin des anciennes annoncée pour début 2027, sans date précise).
La fonction accepte les deux : elle prend la clé secrète nommée **`default`** si elle existe, sinon
`service_role`. Avant de désactiver les anciennes clés :

1. Dans **Project Settings › API Keys**, vérifie qu'une clé secrète nommée `default` existe.
2. Vérifie que l'app utilise la clé `sb_publishable_…` (étapes 5, 6 et 9), y compris dans les versions
   déjà installées : une app construite avec la clé `anon` ne se connectera plus.
3. Redéploie la fonction, puis, sur un **projet d'essai**, désactive les anciennes clés, connecte-toi,
   synchronise et supprime un compte de test. Fais la même chose en production seulement ensuite.

Source : <https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys>.

### Effacer les captures de plus de 12 mois

La politique de confidentialité promet 12 mois au plus pour les captures jointes à « Donner mon
avis ». La fonction `purge-feedback` les efface ; Supabase l'appelle chaque nuit.

1. Invente un long mot de passe au hasard (40 caractères), utilisé seulement ici, puis dans PowerShell :

```powershell
npx supabase secrets set PURGE_SECRET=TON_SECRET --project-ref TON_REF_DE_PROJET
npx supabase functions deploy purge-feedback --no-verify-jwt --project-ref TON_REF_DE_PROJET
```

   `--no-verify-jwt` est voulu : ce n'est pas un utilisateur qui appelle, c'est le secret qui protège.

2. Dans **Integrations**, active **Cron** et **pg_net**. Puis, dans le **SQL Editor** :

```sql
select vault.create_secret('TON_SECRET', 'mysky_purge');
select cron.schedule('mysky-purge-feedback', '15 3 * * *', $$
  select net.http_post(
    url := 'https://TON_REF_DE_PROJET.supabase.co/functions/v1/purge-feedback',
    headers := jsonb_build_object('x-purge-secret',
      (select decrypted_secret from vault.decrypted_secrets where name = 'mysky_purge'))
  );
$$);
```

3. Le lendemain, **Edge Functions › purge-feedback › Logs** doit montrer un appel avec la réponse 200.

## 4. Activer la connexion par e-mail et les adresses de retour

### 4.1 E-mail

1. **Authentication** › **Sign In / Providers** (selon la version : **Providers**) › **Email** :
   vérifie que **Enable Email provider** est activé.
2. Laisse **Confirm email** activé : à l'inscription, Supabase envoie un lien de confirmation.
3. Google et Apple sont facultatifs et ne marchent que dans un **build de développement** ou de
   production, pas dans Expo Go (voir `docs/CHECKLIST-APPAREIL.md`). Pour les activer plus tard,
   suis les guides Supabase « Login with Google » et « Login with Apple ».

### 4.2 Envoi des e-mails (SMTP) : obligatoire avant d'ouvrir l'app au public

Sans serveur d'envoi à toi, Supabase n'envoie les e-mails (confirmation, mot de passe oublié)
**qu'aux membres de l'équipe de ton projet**, et **2 par heure** au plus (limite actuelle, elle peut
changer). C'est suffisant pour tes propres essais ; tous les autres utilisateurs ne recevront rien et
ne pourront pas confirmer leur compte.
Source : <https://supabase.com/docs/guides/auth/auth-smtp>.

1. Crée un compte chez un service d'envoi d'e-mails (Resend, Brevo, Amazon SES, Postmark…).
2. Ajoute-y **ton nom de domaine** et les enregistrements DNS demandés (SPF, DKIM, et si possible
   DMARC), puis attends qu'il soit validé. Sinon les e-mails finissent en spam ou sont refusés.
3. Récupère les informations SMTP : serveur (host), port, utilisateur, mot de passe.
4. Dans Supabase, **Authentication** › **Emails** › **SMTP Settings** : active **Enable custom SMTP**,
   remplis ces champs, l'adresse d'expéditeur (ex. `ne-pas-repondre@ton-domaine`) et le nom
   (`MySky`), puis **Save**.
5. **Authentication** › **Rate Limits** : la limite passe à 30 e-mails par heure ; augmente-la avant
   un lancement.
6. Vérifie : crée un compte avec une adresse qui **n'est pas** membre de ton équipe Supabase.

> Le mot de passe SMTP est un secret : il se saisit **seulement** dans Supabase, jamais dans
> `.env.local`, le code ou une variable `EXPO_PUBLIC_*`.

### 4.3 Adresses de retour (Redirect URLs)

Le lien reçu par e-mail (confirmation, mot de passe oublié) doit rouvrir l'app. Le code construit
ces adresses avec `Linking.createURL('auth/callback')` et `Linking.createURL('auth/reset')`
(`src/modules/identity/auth/service.ts`), avec le schéma **`mysky`** déclaré dans `app.json`
(`"scheme": "mysky"`). Les écrans qui les reçoivent sont `src/app/auth/callback.tsx` et
`src/app/auth/reset.tsx`.

1. **Authentication** › **URL Configuration**.
2. **Site URL** : `mysky://auth/callback`
3. **Redirect URLs** › **Add URL**. Sur le projet de **production**, ajoute ces deux adresses et
   **aucune autre** :

   | Adresse | Pour |
   |---|---|
   | `mysky://auth/callback` | build de développement et app installée : confirmation, Google, Apple |
   | `mysky://auth/reset` | build de développement et app installée : nouveau mot de passe |

4. Clique sur **Save**.

**Projet d'essai seulement** (`mysky-test`), pour tester dans Expo Go, ajoute aussi :

| Adresse | Pour |
|---|---|
| `exp://**/--/auth/callback` | Expo Go (l'adresse contient l'IP de ton PC, d'où `**`) |
| `exp://**/--/auth/reset` | Expo Go |

> Pas d'adresse `exp://` en production : `**` accepte n'importe quel ordinateur, et un lien de
> connexion pourrait donc être envoyé ailleurs que dans MySky. Si tu les avais ajoutées, retire-les,
> puis vérifie sur un téléphone que les liens d'inscription et de mot de passe oublié ouvrent
> toujours l'app installée.

## 5. Récupérer l'URL et la clé publique

1. **Project Settings** (roue dentée) › **API Keys** (ou **Data API** / **API** selon la version).
2. Copie :
   - **Project URL** : `https://xxxxxxxxxxxx.supabase.co` ;
   - la clé **publishable** (`sb_publishable_…`) ; si ton projet n'affiche que l'ancien système,
     la clé **anon public** (longue, commence par `eyJ…`).
3. **Ne copie pas** la clé `service_role` ni une clé `sb_secret_…`. Si tu l'as collée quelque part
   par erreur, régénère-la dans ce même écran.

## 6. Écrire `.env.local`

L'app lit exactement ces variables (`src/shared/config/env.ts`) :

| Variable | Valeur |
|---|---|
| `EXPO_PUBLIC_SUPABASE_URL` | l'URL du projet (doit commencer par `https://`) |
| `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | la clé publishable (nouveau nom) |
| `EXPO_PUBLIC_SUPABASE_ANON_KEY` | ou la clé anon (ancien nom, même rôle) |

Une seule des deux clés suffit ; si les deux sont remplies, la publishable est prise.

Dans PowerShell, depuis le dossier du dépôt :

```powershell
Copy-Item .env.example .env.local
notepad .env.local
```

Remplis puis enregistre, par exemple :

```dotenv
EXPO_PUBLIC_SUPABASE_URL=https://abcdefghijklmnop.supabase.co
EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_xxxxxxxxxxxxxxxx
```

Pas d'espace autour de `=`, pas de guillemets.

### Vérifier que `.env.local` ne sera jamais commité

```powershell
git check-ignore -v .env.local
```

La réponse attendue ressemble à `.gitignore:34:.env*.local	.env.local` : le fichier est ignoré.
S'il n'y a **aucune** réponse, arrête-toi : ne fais pas de commit, et ajoute la ligne `.env.local`
à `.gitignore`. Vérifie aussi `git status` : `.env.local` ne doit jamais y apparaître.

## 7. Redémarrer Expo

Les variables `EXPO_PUBLIC_*` sont lues au démarrage du serveur : il faut le relancer, en vidant le
cache.

```powershell
# Arrête le serveur en cours avec Ctrl+C, puis :
npx expo start --clear          # build de développement (expo-dev-client est installé)
npx expo start --go --clear     # ou : ouvrir dans Expo Go
```

Pendant que le serveur tourne, la touche **s** bascule entre build de développement et Expo Go.

## 8. Vérifier la connexion

1. Ouvre l'app, puis **Profil › Compte et synchronisation**. L'écran ne doit **plus** dire
   « Comptes pas encore disponibles ».
2. **Créer mon compte** avec une vraie adresse e-mail et un mot de passe (10 caractères au moins,
   par exemple 3 ou 4 mots).
3. Ouvre l'e-mail de confirmation **sur le téléphone** et touche le lien : l'app se rouvre et tu es
   connecté. (Dans Supabase, **Authentication › Users** montre le nouvel utilisateur.)
4. **Réglages › Mes données** affiche « Tes données sont sauvegardées sur ton compte ». Touche
   **Sauvegarder maintenant** : le message « Sauvegardé » et l'heure apparaissent.
5. Dans Supabase, **Table Editor** › `subjects` (ou `tasks`) : tes lignes sont là, avec ton
   `user_id`.
6. Pour aller plus loin (deuxième téléphone, conflits, hors connexion) : `docs/CHECKLIST-APPAREIL.md`.

## 9. Donner les clés à EAS (avant un build de test ou de store)

`.env.local` reste sur ton PC : EAS ne le reçoit pas. Sans cette étape, l'app publiée n'aurait ni
comptes ni sauvegarde ; le build s'arrête donc avec un message si les clés manquent.

```powershell
npx eas-cli@latest env:create --name EXPO_PUBLIC_SUPABASE_URL --value "https://xxxx.supabase.co" --environment production --environment preview --environment development --visibility plaintext
npx eas-cli@latest env:create --name EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY --value "sb_publishable_xxxx" --environment production --environment preview --environment development --visibility plaintext
npx eas-cli@latest env:list --environment production
```

Ces deux valeurs sont publiques. La clé `service_role` ne va jamais ici.

### Si ça ne marche pas

| Ce que tu vois | Cause probable |
|---|---|
| « Comptes pas encore disponibles » | `.env.local` mal nommé, mal rempli ou serveur pas relancé avec `--clear` |
| L'app plante au démarrage après l'ajout de l'URL | l'URL ne commence pas par `https://` |
| Le lien de l'e-mail ouvre une page d'erreur | adresse de retour manquante (étape 4.3), ou lien ouvert sur le PC au lieu du téléphone |
| L'e-mail de confirmation n'arrive pas | SMTP pas configuré : seuls les membres de l'équipe du projet reçoivent des e-mails, 2 par heure (étape 4.2) |
| « Supprimer mon compte » échoue | fonction `delete-account` pas déployée, ou anciennes clés désactivées sans clé secrète `default` (étape 3) |
| Rien n'arrive dans les tables | SQL de l'étape 2 pas exécuté (ou ancienne version) : relance-le |
| Les modifications restent « en attente » après une mise à jour de l'app | SQL pas relancé avant la publication (étape 2) : relance-le, elles partiront toutes seules |
| Une pièce jointe n'est jamais envoyée | le compte a atteint 100 Mo de fichiers |

Ne touche jamais aux règles RLS à la main pour « débloquer » : relance le fichier SQL du dépôt.
