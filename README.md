# Siksoft

Site vitrine et plateforme de suivi des projets. Le front-end utilise HTML, CSS et JavaScript. L’API tourne sous Node.js et stocke ses données dans SQLite.

## Prérequis

- Node.js 22.5 ou une version plus récente (`node:sqlite` est fourni par Node.js).
- npm.

## Lancer le projet

À la racine du projet, installe les dépendances du front-end :

```bash
npm install
```

Configure le backend en copiant `.env.example` vers `.env`. Renseigne `APP_URL` avec l’adresse de l’application. Configure SMTP pour envoyer les liens de réinitialisation, les confirmations de demandes et les notifications de messages ; sans SMTP, les courriels restent en attente dans la boîte d’envoi locale.

Dans un premier terminal, lance l’API :

```bash
npm run api
```

Dans un second terminal, démarre Vite :

```bash
npm run dev
```

Ouvre l’adresse affichée par Vite, généralement `http://localhost:5173/`. Vite redirige les requêtes `/api` vers le serveur local sur le port 3000. Ne lance pas `src/index.html` par double-clic : le navigateur ne sert alors pas correctement les images et les chemins du site.

Pour créer le premier compte administrateur, lance une fois :

```bash
npm run create-admin
```

Le script demande le nom, l’adresse e-mail et un mot de passe d’au moins 12 caractères. Le mot de passe est saisi sans être affiché. Il n’existe pas de compte ni de mot de passe par défaut.

## Base de données et e-mail

La base est créée automatiquement dans `data/siksoft.sqlite`. Ce fichier local est ignoré par Git. Les tables et les services de départ sont créés au premier lancement de l’API.

Pour activer les notifications e-mail, renseigne dans `.env` un serveur SMTP TLS implicite (habituellement le port 465), `SMTP_FROM`, `SMTP_ADMIN_TO` et les identifiants fournis par le service e-mail. Sans SMTP, les demandes restent enregistrées et les messages sortants restent dans la boîte d’envoi locale.

## API principale

| Méthode | Route | Utilisation |
| --- | --- | --- |
| GET | `/api/services`, `/api/projects` | Catalogue public et filtres catégorie/technologie |
| GET | `/api/projects/:id-ou-slug` | Fiche publique d’une réalisation publiée |
| POST | `/api/contact` | Contact ou demande de devis |
| POST | `/api/auth/register` | Inscription publique d’un compte client |
| POST | `/api/auth/login`, `/api/auth/logout` | Ouverture et fermeture de session |
| PATCH | `/api/auth/profile`, `/api/auth/password` | Modifier ses coordonnées ou son mot de passe |
| POST | `/api/auth/password-reset/request`, `/confirm` | Demander puis confirmer une réinitialisation par courriel |
| GET | `/api/client/projects` | Projets du client connecté, avec jalons et livrables |
| GET/POST/PATCH/DELETE | `/api/client/requests/...` | Demandes personnelles, modifiables ou annulables tant qu’elles sont nouvelles |
| GET/POST | `/api/client/messages` | Messagerie client et équipe, avec alertes e-mail et compteur de messages non lus |
| GET | `/api/client/invoices` | Factures personnelles, liens PDF et liens de paiement configurés |
| GET | `/api/client/activity`, `/notifications` | Activité récente et notifications non lues |
| GET/PATCH/POST | `/api/team/projects/...` | Projets assignés, statut, jalons et livrables |
| GET/POST | `/api/admin/invoices` | Consulter ou créer les factures et leurs liens PDF/paiement |
| GET/PATCH | `/api/admin/client-requests` | Consulter et traiter les demandes client |
| GET/POST/PATCH/DELETE | `/api/admin/...` | Gestion des projets, services, catégories, technologies, demandes et comptes |

Les routes privées vérifient la session et le rôle du compte. La description détaillée des routes et des concepts se trouve dans [agent.md](agent.md).

Le bouton **Créer mon compte** de l’accueil ouvre l’inscription publique. Une inscription crée toujours un compte client, connecte la personne et l’envoie à son tableau de bord. L’adresse e-mail n’est pas vérifiée ; la réinitialisation du mot de passe utilise un lien à usage unique valable 30 minutes. Les nouveaux comptes voient leurs projets après qu’un administrateur leur a associé un projet. Les factures sont créées par l’API d’administration avec des liens PDF et de paiement hébergés par le service choisi.

Les messages SMTP en attente sont repris par le worker toutes les minutes ; les tentatives infructueuses utilisent un délai progressif.

## Construire le front-end

```bash
npm run build
npm run preview
```

La sortie statique multipage est générée dans `dist/`, avec l’accueil, l’inscription, la connexion, la réinitialisation du mot de passe et le tableau de bord. En production, l’API Node.js doit également être lancée et configurée pour la même origine que le site.

## Où modifier le projet

- `src/index.html` et `src/pages/` : pages et formulaires.
- `src/css/` : styles organisés par base, composants, mise en page et page.
- `src/js/` : interactions de l’interface et appels API.
- `server/` : routes HTTP, règles métier, sécurité, SQLite et e-mail.
- `public/assets/` : illustrations et icônes statiques.
- `vite.config.js` : racine `src/`, dossier `public/` et proxy API local.
- `agent.md` : guide pédagogique pour comprendre et faire évoluer le site.

## Journal des modifications

- 2026-12-08 — Ajout du backend Node.js/SQLite selon le document UML : API publique, contact/devis, sessions, rôles, gestion des projets et suivi client/équipe.
- 2026-12-08 — Ajout d’une boîte d’envoi SMTP persistante, d’un outil de création du premier administrateur et de l’intégration API au formulaire de contact, au catalogue et à l’espace projet.
- 2026-12-08 — Vérification de la boîte d’envoi toutes les minutes afin de reprendre rapidement les notifications dont le serveur SMTP était momentanément indisponible.
- 2026-12-08 — Renforcement de la validation backend pour les rôles, booléens, URLs, dates, slugs et positions de catalogue.
- 2026-12-08 — Correction de l’import TLS SMTP : Node.js exporte `connect` depuis `node:tls`, utilisé sous le nom local `tlsConnect`.
- 2026-12-08 — Ajout de l’inscription publique depuis l’accueil : création limitée au rôle client et ouverture automatique d’une session.
- 2026-12-08 — Configuration de Vite pour inclure l’accueil, l’inscription, la connexion et le tableau de bord dans la construction de production.
- 2026-12-08 — Correction de l’inscription et des écritures groupées : remplacement de `db.transaction()` (absent de `node:sqlite`) par `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`.
- 2026-12-08 — Suppression du quota horaire d’inscription par adresse IP ; page d’inscription recentrée dans une carte dédiée.
- 2026-12-08 — Ajout de `hero-innovation.svg` en arrière-plan de l’inscription, sous un voile qui garde le formulaire lisible.
- 2026-12-08 — Documentation des commandes, variables d’environnement, modèle de sécurité et notions backend dans README et `agent.md`.
- 2026-12-08 — Vérification syntaxique des modules JavaScript, initialisation SQLite et construction front-end avec Vite réussies.
