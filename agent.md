# Guide pédagogique — Siksoft

Ce guide présente le fonctionnement du site et de son API. Il s’adresse à un élève ingénieur ou développeur qui apprend à concevoir une application web complète.

## 1. Vue d’ensemble : du navigateur à la base de données

Une application web sépare généralement quatre responsabilités :

1. **HTML** décrit les informations et les formulaires.
2. **CSS** règle l’apparence, les espacements et l’adaptation aux écrans.
3. **JavaScript côté navigateur** réagit aux actions et envoie des requêtes à l’API.
4. **JavaScript côté serveur** valide les demandes, applique les règles métier et lit ou écrit les données persistantes.

Pour Siksoft, le navigateur charge `src/index.html`. Vite sert cette page et transmet les requêtes `/api` au serveur Node.js. Le serveur lit et écrit dans SQLite. Les fichiers de `public/` sont servis comme ressources statiques : ils ne contiennent pas les données de la base.

```text
Navigateur → Vite → API Node.js → SQLite
                  ↘ images/icônes dans public/
```

## 2. Organisation du dépôt

```text
Siksoft/
├── media/                  Maquette graphique et document UML
├── public/
│   └── assets/             Illustrations et icônes statiques
├── src/
│   ├── index.html           Page vitrine et formulaire de contact
│   ├── pages/               Connexion et espace projet
│   ├── css/                 Styles de base, composants et pages
│   └── js/                  Interface, appels API et modules
├── server/
│   ├── app.js               Routes HTTP et cas d’utilisation
│   ├── db.js                Tables SQLite et données de référence
│   ├── security.js          Hachage de mot de passe et jetons de session
│   ├── validation.js        Vérification des entrées
│   ├── mailer.js            Envoi SMTP et boîte d’attente
│   └── scripts/             Outils administratifs
├── vite.config.js           Racine front-end, ressources et proxy API
└── package.json             Commandes de lancement
```

## 3. Front-end : HTML, CSS et JavaScript

`src/index.html` contient la structure. `src/css/main.css` importe les feuilles CSS dans un ordre commun : reset, variables, typographie, mise en page, composants, puis styles de page.

Un sélecteur CSS par classe, comme `.service-card`, cible un élément qui porte `class="service-card"`. Les règles de `src/css/pages/home.css` utilisent une grille CSS pour les cartes et des points de rupture (`@media`) pour adapter leur nombre de colonnes aux petits écrans.

Les SVG dans `public/assets/` se référencent depuis la racine du site :

```html
<img src="/assets/images/hero-innovation.svg" alt="Illustration technologique">
```

Dans `src/js/main.js`, le navigateur utilise `fetch` via `src/js/services/api.js`. Le JavaScript crée les éléments de catalogue avec `textContent` : cela insère le texte comme contenu, sans interpréter une description reçue de l’API comme du HTML.

## 4. API HTTP et format JSON

Une API REST donne des noms de ressources aux routes. Les méthodes HTTP indiquent l’action :

- `GET` lit des données.
- `POST` crée une demande ou une ressource.
- `PATCH` modifie certains champs.
- `DELETE` supprime ou archive une ressource.

Exemple d’appel du formulaire de contact :

```js
await apiRequest("/contact", {
  method: "POST",
  body: { name, email, message, requestType: "contact" },
});
```

Le navigateur envoie du JSON. L’API renvoie un code HTTP, par exemple `201` pour une demande créée, ou `400` quand les données reçues ne sont pas valides. `apiRequest` transforme les erreurs de l’API en messages que l’interface peut afficher.

## 5. Modèle de données issu du diagramme UML

`server/db.js` crée les tables principales :

- `users` : client, membre de l’équipe ou administrateur.
- `projects` : réalisation, catégorie, client éventuel, statut, images et visibilité.
- `project_technologies` et `project_members` : relations plusieurs-à-plusieurs.
- `milestones` et `deliverables` : étapes et liens de livraison rattachés à un projet.
- `services`, `categories`, `technologies` : listes de référence administrables.
- `contact_requests` : messages et demandes de devis sans compte requis.
- `sessions` : sessions de connexion persistées sous forme de hash de jeton.
- `email_outbox` : notifications à envoyer et tentatives de renvoi.

Les clés étrangères protègent les relations. Les requêtes SQL passent par des paramètres (`?`) préparés plutôt que de concaténer les saisies utilisateur : cela empêche une valeur reçue d’être interprétée comme du code SQL.

`node:sqlite` fournit `DatabaseSync`, mais pas le helper `db.transaction(callback)` de Better SQLite. Pour grouper plusieurs écritures atomiques avec cette API, le projet utilise donc `BEGIN IMMEDIATE`, puis `COMMIT` si tout réussit, ou `ROLLBACK` si une erreur survient. Le callback reste synchrone afin que la transaction ne reste pas ouverte pendant un traitement asynchrone.

La base locale est créée dans `data/siksoft.sqlite` au démarrage du serveur. Elle est ignorée par Git. SQLite provient du module intégré `node:sqlite` de Node.js ; ce module affiche encore un avertissement d’expérimentation dans certaines versions de Node.

## 6. Validation et règles métier

`server/validation.js` vérifie les champs avant leur usage : texte, e-mail, identifiant, énumération, date et URL. Les routes traduisent une erreur de validation en code `400`. Les identifiants de service, technologie, client et membre sont aussi vérifiés dans la base avant d’être reliés.

Les validations s’appliquent aussi aux valeurs qui semblent simples : un booléen reçu sous forme de texte ne doit pas être converti silencieusement, une date de fin ne peut pas précéder la date de début, et un slug vide ne doit pas arriver dans une colonne unique. Les URLs refusent les identifiants intégrés et la production exige HTTPS.

Les statuts métier principaux sont `brouillon`, `en cours`, `livré` et `archivé`. Seuls les projets dont `is_visible` est vrai sont retournés dans le catalogue public. L’API filtre également par slug de catégorie ou de technologie.

## 7. Authentification et autorisations

Le mot de passe n’est jamais enregistré en clair : `server/security.js` le hache avec `scrypt` et un sel aléatoire. Après connexion, le serveur crée un jeton aléatoire ; seul le hash de ce jeton est sauvegardé dans la table `sessions`. Le navigateur reçoit le jeton dans un cookie `HttpOnly`, `SameSite=Lax`, et `Secure` en production.

Les rôles contrôlent les routes :

- **Client** : peut s’inscrire publiquement ; l’API impose le rôle `client` et ne lit que les projets dont son compte est propriétaire.
- **Membre** : ne modifie que les projets qui lui sont assignés.
- **Administrateur** : gère le catalogue, les comptes, les demandes et les affectations.

Le code vérifie l’accès à chaque requête privée côté serveur. Masquer un bouton dans le navigateur ne constitue jamais une protection d’accès. Les tentatives de connexion et de contact sont limitées par adresse réseau, et les modifications depuis un navigateur contrôlent l’origine de la requête.

L’inscription publique valide le nom, l’adresse e-mail unique et un mot de passe d’au moins 12 caractères. Elle ne reçoit pas de champ de rôle depuis l’interface : le rôle est fixé par la requête SQL côté serveur. Après création, le serveur ouvre une session. Une vérification de l’adresse e-mail n’est pas encore incluse ; elle pourra être ajoutée plus tard avec un jeton temporaire envoyé par SMTP.

À la demande du propriétaire du projet, l’inscription ne comporte actuellement pas de quota par adresse IP ou par heure. Les vérifications de format, l’adresse e-mail unique et le mot de passe minimal restent appliqués. La connexion et le formulaire de contact conservent leurs limites distinctes.

Les liens de livrables sont délivrés après vérification de la session et du lien entre l’utilisateur et le projet. Pour des documents privés, le lien stocké devrait être une URL HTTPS privée ou temporaire fournie par un stockage sécurisé.

## 8. E-mail et file d’attente

Les demandes sont enregistrées avant l’envoi d’e-mail. Le serveur place les notifications dans `email_outbox`, puis les envoie par SMTP TLS implicite si `SMTP_HOST`, `SMTP_FROM`, `SMTP_ADMIN_TO` et les identifiants correspondants sont configurés dans `.env`. Les erreurs d’envoi conservent le message en base et programment une nouvelle tentative avec un délai croissant.

Le worker vérifie chaque minute si des messages sont prêts à être renvoyés. Cette vérification périodique est séparée de la route HTTP : l’enregistrement d’une demande ne dépend donc pas de la disponibilité immédiate du serveur SMTP.

Le transport TLS intégré à Node.js s’importe avec `import { connect } from "node:tls"`. On peut donner à cet import un alias local (`connect as tlsConnect`) pour mieux décrire son usage, mais l’alias ne change pas le nom exporté par Node.

Sans ces variables, le site peut enregistrer une demande, mais il ne peut pas contacter une boîte e-mail externe. Ne place jamais les mots de passe SMTP dans Git ou dans le JavaScript du navigateur.

## 9. Lancer le projet et créer un compte

Node.js 22.5 ou plus récent est requis pour `node:sqlite`.

```bash
npm install
npm run api            # terminal 1 : API sur http://localhost:3000
npm run dev            # terminal 2 : site sur http://localhost:5173
npm run create-admin   # création interactive du premier administrateur
npm run build          # compilation front-end dans dist/
```

Vite proxy `/api` vers le serveur. On peut ainsi appeler `/api/projects` depuis la page sans exposer le port backend au code front-end. Les paramètres d’environnement sont documentés dans `.env.example`.

La construction déclare quatre entrées HTML dans `vite.config.js` : accueil, connexion, inscription et tableau de bord. Sans ces entrées Rollup, Vite ne construirait que la page d’accueil et omettrait les autres pages de `dist/`.

## 10. Faire une modification et l’expliquer

Pour ajouter un cas d’utilisation, identifie d’abord la ressource et son rôle dans le diagramme UML. Ajoute la table ou la relation nécessaire dans `server/db.js`, puis la validation, la route, la règle d’accès et enfin l’appel depuis l’interface. Vérifie que le navigateur ne peut lire que les données prévues pour son rôle.

À chaque changement du projet :

1. Ajoute une entrée datée au journal du `README.md`.
2. Ajoute une note dans le journal pédagogique de ce fichier expliquant la notion apprise.
3. Mets à jour les sections ci-dessus si l’organisation ou le fonctionnement a changé.

## Journal pédagogique

- 2026-12-08 — Ajout du serveur Node.js et SQLite : apprentissage des routes REST, des tables relationnelles, des validations, des sessions, des rôles et de la file SMTP.
- 2026-12-08 — Connexion de la vitrine, du formulaire de contact, de l’authentification et du tableau de bord à l’API.
- 2026-12-08 — Ajout du traitement périodique de la file SMTP : comprendre le motif de reprise différée et la séparation entre requête web et tâche d’arrière-plan.
- 2026-12-08 — Renforcement des validations : importance des types JSON, de l’ordre des dates, des slugs non vides et des URLs HTTPS en production.
- 2026-12-08 — Correction de l’import de `node:tls` et ajout d’un exemple pédagogique sur les alias d’import ES modules.
- 2026-12-08 — Ajout de l’inscription autonome des clients : rôle forcé côté serveur, validation du mot de passe et création de session.
- 2026-12-08 — Configuration de la construction Vite multipage pour inclure les pages d’inscription, connexion et tableau de bord.
- 2026-12-08 — Correction d’une incompatibilité d’API SQLite qui faisait échouer la création de compte : découverte de l’absence de `db.transaction()` dans `node:sqlite` et ajout des transactions SQL explicites.
- 2026-12-08 — Suppression du plafond d’inscription par machine à la demande du propriétaire ; les limites de connexion et de contact restent séparées.
- 2026-12-08 — Ajout d’une image de fond CSS avec `background-size: cover` et un dégradé superposé pour préserver le contraste du formulaire.
- 2026-12-08 — Mise à jour des consignes de modification : chaque changement futur doit être résumé dans README et expliqué dans ce guide.
