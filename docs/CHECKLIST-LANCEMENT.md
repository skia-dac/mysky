# Avant d'ouvrir MySky au public

Ce que le code ne peut pas faire à ta place.

## Supabase

- [ ] SQL rejoué et fonction `delete-account` redéployée après cette mise à jour (`docs/GUIDE-SUPABASE.md`, étapes 2 et 3).
- [ ] SMTP configuré et testé avec une adresse hors de l'équipe (étape 4.2).
- [ ] Effacement automatique : active l'extension **pg_cron** (Database › Extensions), puis exécute dans le SQL Editor le bloc ci-dessous. Sans lui, les vieux retours et rapports ne partent qu'à l'arrivée d'un nouveau, et les durées annoncées ne sont pas garanties.

  ```sql
  select cron.schedule('mysky-purge', '15 3 * * *', $$
    delete from public.feedback where created_at < now() - interval '12 months';
    delete from public.error_reports where created_at < now() - interval '90 days';
  $$);
  ```

- [ ] Région écrite dans `src/shared/legal.ts` (`serverRegion`), puis `npm run privacy:build`.

## Pages publiques

- [ ] `docs/privacy/` et `docs/suppression-compte/` en ligne (par exemple GitHub Pages, dossier `/docs`). Attention : GitHub Pages publie **tout** le dossier `docs`, audits compris. Pour l'éviter, ne copie que ces deux dossiers sur un site.
- [ ] Les deux adresses s'ouvrent sur un téléphone, sans connexion à un compte.

## Avocat (Cameroun, loi n° 2024/017)

- [ ] Héberger hors du Cameroun : faut-il une autorisation préalable, et comment la demander ?
- [ ] Formalités pour des données sensibles (poids, humeur) et financières.
- [ ] Comptes de mineurs : l'accord des parents demandé dans le texte suffit-il ?
- [ ] Les durées (12 mois pour les retours, 90 jours pour les erreurs) conviennent-elles ?

La politique dit seulement que la loi « encadre » ces transferts. Elle n'affirme plus qu'ils sont conformes : ajoute-le seulement quand c'est confirmé.

## Stores

- [ ] Formulaires remplis avec le tableau de `docs/PRIVACY_POLICY.md`.
- [ ] Lien de suppression du compte saisi dans Play Console.
- [ ] La politique de confidentialité a changé : le dire dans les notes de mise à jour (la politique le promet).

## Traiter une demande de suppression reçue par e-mail

1. Vérifie que le message vient de l'adresse du compte. Sinon, écris à l'adresse du compte pour confirmer.
2. Supabase › **Storage** : supprime le dossier `<id du compte>` dans `mysky-files` **et** `mysky-feedback`.
3. Supabase › **Authentication › Users** : supprime l'utilisateur. Ses lignes partent avec lui.
4. Réponds à la personne, dans un délai d'un mois.

## Suivre les pannes

- Erreurs JavaScript : Supabase › **Table Editor** › `error_reports` (seulement les utilisateurs qui ont activé les rapports). Les positions `index.android.bundle:1:1234` se lisent avec la source map du build.
- Promesses rejetées sans être traitées : pas toujours vues en production.
- Plantages natifs, non couverts par ces rapports : Play Console › **Android vitals**, et Xcode › **Organizer** › Crashes.
