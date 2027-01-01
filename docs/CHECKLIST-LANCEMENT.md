# Avant d'ouvrir MySky au public

Ce que le code ne peut pas faire à ta place. Ne coche une case qu'après l'avoir fait ou vu toi-même.

**Ordre conseillé (Android d'abord)** : comptes et clés › Supabase et pages publiques › avocat › formulaires et fiche du store › build de test fermé › 14 jours de test › demande d'accès à la production › publication. Compte au moins trois semaines entre le début du test fermé et la publication.

## Comptes et clés à protéger

- [ ] Connexion en deux étapes activée sur **Google** (compte Play), **Expo**, **GitHub**, **Supabase**, et sur l'e-mail qui permet de les récupérer. Codes de secours rangés hors du téléphone.
- [ ] Compte développeur Google Play : 18 ans ou plus, nom légal, paiement unique, vrai téléphone Android pour la vérification.
- [ ] `npx eas-cli@latest login` puis `npx eas-cli@latest init` : crée le projet Expo et écrit son identifiant dans `app.json`. Relis le changement, puis commite-le.
- [ ] Après le premier build de production, copie de la **clé de signature** : `npx eas-cli@latest credentials` › Android › production › télécharger dans `credentials.json` et le fichier `.jks`. Range les deux dans ton gestionnaire de mots de passe ou sur un disque chiffré, **jamais dans le dépôt**, puis efface-les du PC.

## Supabase

- [ ] SQL rejoué et fonction `delete-account` redéployée après cette mise à jour, **avant** de publier l'app (`docs/GUIDE-SUPABASE.md`, étapes 2 et 3).
- [ ] Projet d'essai, anciennes clés désactivées : connexion, synchronisation et suppression d'un compte fonctionnent (étape 3).
- [ ] Production : seulement les deux adresses de retour `mysky://`, aucune `exp://` (étape 4.3).
- [ ] SMTP configuré et testé avec une adresse hors de l'équipe (étape 4.2).
- [ ] Effacement automatique : active l'extension **pg_cron** (Database › Extensions), puis exécute dans le SQL Editor le bloc ci-dessous. Sans lui, les vieux retours et rapports ne partent qu'à l'arrivée d'un nouveau, et les durées annoncées ne sont pas garanties.

  ```sql
  select cron.schedule('mysky-purge', '15 3 * * *', $$
    delete from public.feedback where created_at < now() - interval '12 months';
    delete from public.error_reports where created_at < now() - interval '90 days';
  $$);
  ```

- [ ] Clés déclarées dans EAS (`docs/GUIDE-SUPABASE.md`, étape 9).
- [ ] Région écrite dans `src/shared/legal.ts` (`serverRegion`), puis `npm run privacy:build`. Sans elle, le build de production s'arrête.
- [ ] Offre **Pro** activée avant l'ouverture au public (environ 25 $ par mois ; vérifie le prix). L'offre gratuite met le projet en pause après une semaine sans activité et n'a **aucune copie automatique**. Laisse la limite de dépense activée.
- [ ] Première copie avec `scripts/backup.mjs`, puis restauration essayée une fois dans un projet d'essai (`docs/EXPLOITATION.md`, partie 4).
- [ ] Plan d'incident relu, registre des traitements complété, contrats (DPA) de Supabase et du service SMTP signés et rangés (`docs/EXPLOITATION.md`).

## Pages publiques

- [ ] Activer les pages : GitHub › Settings › Pages › Source : **GitHub Actions**. Le workflow `pages.yml` ne publie que `privacy` et `suppression-compte`, et refuse tant que la région est vide.
- [ ] Adresses : `https://skia-dac.github.io/mysky/privacy/` et `https://skia-dac.github.io/mysky/suppression-compte/`.
- [ ] Les deux adresses s'ouvrent sur un téléphone, sans connexion à un compte.

## Avocat (Cameroun, loi n° 2024/017)

- [ ] Héberger hors du Cameroun : faut-il une autorisation préalable, et comment la demander ?
- [ ] Formalités pour des données sensibles (poids, humeur) et financières.
- [ ] Comptes de mineurs : l'app demande l'accord d'un parent (nom et case à cocher sur le téléphone) avant tout envoi. Est-ce une preuve suffisante ? Faut-il une autorisation de l'Autorité pour leurs données sensibles (poids, humeur) ?
- [ ] Les durées (12 mois pour les retours, 90 jours pour les erreurs) conviennent-elles ?

La politique dit seulement que la loi « encadre » ces transferts. Elle n'affirme plus qu'ils sont conformes : ajoute-le seulement quand c'est confirmé.

## Icône de MySky (bloquant)

- [ ] La fonction `purge-feedback` est déployée et sa tâche Cron répond 200 (GUIDE-SUPABASE, étape 3).
- [ ] **Les images actuelles sont celles du modèle d'Expo**, pas celles de MySky : `assets/icon.png`, `splash-icon.png`, `android-icon-foreground.png`, `android-icon-background.png`, `android-icon-monochrome.png` et `favicon.png`. Remplace-les par ton logo, aux mêmes tailles.
- [ ] Refais ensuite `store/fr/icon-512.png` et `store/en/icon-512.png` (512 × 512) à partir de la nouvelle icône.
- [ ] `node scripts/check-store.mjs --release` réussit. Il échoue tant que l'icône d'Expo est là.

## Fiche du store

Prêts à relire dans `store/fr` et `store/en` : `title.txt`, `short.txt` (80 caractères au plus), `full.txt`, `icon-512.png`, `feature-1024x500.png`.

- [ ] Textes relus : ils ne citent que des fonctions présentes dans l'app. N'ajoute ni chiffre d'utilisateurs, ni avis inventé, ni « sécurisé » ou « conforme », ni rappel « à la minute ».
- [ ] Captures d'écran prises dans la **vraie app**, avec des données inventées (aucun vrai nom) : 2 à 8, au moins 4 en 1080 × 1920, en français et en anglais.
- [ ] App **gratuite**, sans achat ni abonnement : un compte Google Play du Cameroun peut publier, mais pas vendre. Ne mets pas non plus de bouton de paiement mobile money dans l'app.
- [ ] Pays de diffusion choisis (voir avec l'avocat pour l'Union européenne).

## Formulaires : réponses proposées

Brouillons à relire. C'est toi qui les valides et les envoies ; en cas de doute, la règle affichée dans la console passe avant ce texte.

**Sécurité des données (Data safety, App Privacy)**

- [ ] Rempli avec le tableau de `docs/PRIVACY_POLICY.md`, y compris la ligne « Accord » (tranche d'âge et nom du parent).
- [ ] Lien de suppression du compte saisi dans Play Console, et les deux pages publiques ouvertes en navigation privée.

**Apps de santé (Health apps)** : obligatoire pour les tests fermés et ouverts et pour la production.

- [ ] *Activity and Fitness* : oui (séances de sport, poids, photos de progression, notés à la main).
- [ ] Humeur et énergie : le choix le plus proche est *Stress Management, Relaxation, Mental Acuity*. **À toi de décider**, en lisant la définition affichée.
- [ ] Tout ce qui est médical (diagnostic, traitement, appareil médical, recherche) : non. MySky ne lit ni capteur ni Health Connect.
- Texte si on demande une description : « MySky permet de noter soi-même ses séances de sport, son poids et son humeur, pour suivre ses habitudes. L'app ne donne aucun avis médical. »

**Fonctions financières (Financial features)**

- [ ] Aucune fonction financière de la liste : ni prêt, ni banque, ni paiement, ni transfert, ni investissement, ni tontine gérée par l'app. Si la console propose un choix qui décrit mieux un simple carnet de dépenses, prends-le.
- Texte si on demande une description : « L'utilisateur note lui-même ses dépenses, ses revenus, ses tontines et l'argent prêté ou emprunté à des proches. MySky ne prête pas, ne garde pas d'argent, n'organise pas de tontine et n'est relié à aucune banque ni à aucun compte Mobile Money. »

**Public visé (Target audience)**

- [ ] Proposition : 13-15 ans, 16-17 ans, 18 ans et plus. **Pas** de tranche sous 13 ans : elle impose les règles « Familles ». Attention, 13-17 ans peut compter comme « enfant » dans certains pays.
- [ ] Attirant pour les moins de 13 ans ? Non. Garde une icône et des captures sobres.
- [ ] Publicité : aucune.

**Classification du contenu**

- [ ] Questionnaire rempli : pas de violence, de sexe, de jeu d'argent ni de contenu partagé entre utilisateurs. Les questions n'ont pas été relues ici.

**Accès à l'app et notes pour l'examen (Google et Apple)**

- [ ] Compte de démonstration **adulte** créé en production, avec des données inventées. Saisis son adresse et son mot de passe **directement dans la console**, jamais dans ce dépôt.
- [ ] Note à coller :

  > MySky is a student planner. Everything works without an account: tap "Commencer" or "Get started" on the last welcome screen. The account is optional and only syncs data between phones; a demo account (adult) is provided in the sign-in fields. Under 18, the app asks for a parent's agreement before any data is sent.
  > Money: the user types their own expenses. MySky is not connected to any bank or Mobile Money account, gives no loans, holds no money and sells nothing.
  > Sport, weight and mood: optional notes typed by the user. No sensor, no medical advice.
  > Account deletion: Profile > Account and sync > Delete my account.

**iPhone (plus tard)**

- [ ] Chiffrement : l'app déclare n'utiliser que le chiffrement standard (`usesNonExemptEncryption: false`). Confirme-le en lisant la question d'Apple.
- [ ] Après le premier envoi, lis l'e-mail d'Apple : il signale un manifeste de confidentialité incomplet, en particulier pour l'extension des widgets.
- [ ] Nouveau questionnaire d'âge d'Apple rempli.
- [ ] Les autorisations s'affichent en anglais sur un iPhone en anglais, en français sur un iPhone en français.

## Build et contrôles

- [ ] **Vérification des développeurs Android** : identité validée et application `com.skiadac.mysky` enregistrée (Play Console, page d'état). Le déploiement commence en janvier 2027 et couvre toutes les sources d'installation ; aucune date n'est connue pour le Cameroun. Les APK `preview` ont une autre clé : ils demanderont peut-être un enregistrement à part.
- [ ] `npx eas-cli@latest build --profile production --platform android`, puis décompresse le `.aab` (renomme-le en `.zip`) et lance `node scripts/check-16kb.mjs <dossier>`. **À partir du 1er février 2027, Google refuse les mises à jour qui échouent à ce contrôle.**
- [ ] Avec [bundletool](https://developer.android.com/tools/bundletool) : `bundletool dump config --bundle=app.aab` montre `PAGE_ALIGNMENT_16K` ; `bundletool dump manifest --bundle=app.aab` montre `targetSdkVersion` 36 et pas `SYSTEM_ALERT_WINDOW`.
- [ ] **Taille du code (fichiers `.dex` du bundle)** : au-dessus de 10 Mo, Google demande à partir du 15 février 2027 un code réduit par R8. Dans tous les cas, essaie le profil `preview-r8` : `npx eas-cli@latest build --profile preview-r8 --platform android`.
- [ ] Sur ce build R8 : les 15 widgets, un toucher sur chacun, le réglage du widget Matière, un rappel app fermée, la tâche de fond, fermer et rouvrir l'app, connexion, photo, PDF. **Seulement si tout marche**, ajoute `"env": { "MYSKY_R8": "1" }` au profil `production` de `eas.json`. Si un widget casse, il faut ajouter `extraProguardRules` pour garder `com.reactnativeandroidwidget.**`.
- [ ] **Source map gardée pour chaque build publié** : sans elle, les rapports d'erreur sont illisibles. Avant le premier build, ajoute au profil `production` de `eas.json` `"buildArtifactPaths": ["android/app/build/generated/sourcemaps/**/*.map"]` (jamais essayé ici), puis télécharge le fichier depuis la page du build et range-le sous le nom « version (build) ». Lecture : `npx metro-symbolicate fichier.map 1 1234`.

## Téléphones

- [ ] `docs/CHECKLIST-APPAREIL.md` déroulée sur trois téléphones au moins : un **Android 11 ou plus ancien**, un **13 ou 14**, un **16**. Dont un **Tecno**, et un modèle de 2 à 3 Go de mémoire si possible.

| Téléphone | Android | Mémoire | Date | Résultat |
|---|---|---|---|---|
| | | | | |

- [ ] Accessibility Scanner (Google) sur les écrans principaux. Attendu : dans les calendriers de 7 colonnes, les cases font moins de 48 de large sur un petit écran ; c'est accepté.
- [ ] Taille du texte au maximum : partie 9 de la checklist. Les grands titres grossissent moins que le reste : ne dis pas que MySky respecte entièrement WCAG 1.4.4.
- [ ] Écran en niveaux de gris : l'état des jours d'une habitude reste lisible grâce aux icônes.
- [ ] Facultatif : les deux parcours de `.maestro/`, jamais lancés jusqu'ici.

## Test fermé (compte Google Play personnel créé après le 13 novembre 2023)

- [ ] Piste **test fermé** créée avec un build `production`. Un APK `preview` envoyé par message ne compte pas.
- [ ] Une vingtaine de personnes invitées, pour garder **au moins 12 testeurs inscrits pendant 14 jours de suite**. Si tu passes sous 12, le compteur repart.
- [ ] Remarques des testeurs et corrections notées au fur et à mesure : la demande d'accès à la production les réclame.
- [ ] Demande d'accès à la production envoyée. Réponse en 7 jours le plus souvent.

## Mises à jour rapides (EAS Update) : facultatif, à faire avant le test fermé

Permet de corriger un écran sans repasser par le store. Rien n'est installé pour l'instant : il faut ton compte Expo.

1. [ ] Ajoute d'abord Expo au texte de confidentialité (`privacy.*`), puis `npm run privacy:build` : Expo recevra des données techniques du téléphone.
2. [ ] `npx eas-cli@latest login`, puis `npx eas-cli@latest init` si ce n'est pas déjà fait.
3. [ ] `npx expo install expo-updates`, puis `npx eas-cli@latest update:configure`.
4. [ ] Dans `app.json`, `"runtimeVersion": { "policy": "appVersion" }`. Un `channel` par profil dans `eas.json`.
5. [ ] `npx prettier --write app.json`, `npm run check`, puis commite `package.json` et `package-lock.json` **ensemble**.
6. [ ] Nouveau build : c'est un module natif, il doit être dans le build du test fermé.
7. [ ] Essai sur `preview` : `npx eas-cli@latest update --channel preview --environment preview`, rouvre l'app deux fois, puis `npx eas-cli@latest update:rollback`. Les données sont intactes.

Règles ensuite :

- Publier : `npx eas-cli@latest update --channel production --environment production`.
- Change le numéro de version (dans `app.json` **et** `package.json`) à chaque changement natif.
- **Jamais de migration de base de données dans une mise à jour rapide.** L'app refuse d'ouvrir une base plus récente qu'elle : un retour en arrière bloquerait les utilisateurs.

## Publication

- [ ] Première version publiée. Google ne propose pas de déploiement progressif pour une **première** publication : le test fermé est le seul filet.
- [ ] **Mises à jour suivantes en déploiement progressif** : par exemple 10 %, puis 50 %, puis 100 %, avec un ou deux jours entre chaque. Arrêt si les plantages montent, si des données manquent ou si la synchronisation échoue (`docs/EXPLOITATION.md`, partie 3).
- [ ] La politique de confidentialité a changé : le dire dans les notes de mise à jour (la politique le promet).

## Après le lancement, avec une date

- [ ] **Avant avril 2027 : Restore Credentials.** Google demandera qu'une app avec connexion, même facultative, retrouve la session sur un nouveau téléphone. Il faut un module natif et un serveur WebAuthn ; la prise en charge par Supabase n'est pas confirmée. À planifier dès le début du test fermé. `allowBackup: false` peut rester, et la clé doit être effacée à la déconnexion.
- [ ] Avant d'augmenter le nombre d'utilisateurs : limites d'e-mails du service SMTP et de Supabase.

## Traiter une demande de suppression reçue par e-mail

1. Vérifie que le message vient de l'adresse du compte. Sinon, écris à l'adresse du compte pour confirmer.
2. Supabase › **Storage** : supprime le dossier `<id du compte>` dans `mysky-files` **et** `mysky-feedback`.
3. Supabase › **Authentication › Users** : supprime l'utilisateur. Ses lignes partent avec lui.
4. Réponds à la personne, dans un délai d'un mois.

## Suivre les pannes

- Erreurs JavaScript : Supabase › **Table Editor** › `error_reports` (seulement les utilisateurs qui ont activé les rapports). Les positions `index.android.bundle:1:1234` se lisent avec la source map du même build (« Build et contrôles »).
- Promesses rejetées sans être traitées : pas toujours vues en production.
- Plantages natifs, non couverts par ces rapports : Play Console › **Android vitals**, et Xcode › **Organizer** › Crashes.
- Routine de chaque semaine, incidents, copies : `docs/EXPLOITATION.md`.
