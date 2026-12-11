# Spec — Serveur Laravel sur Infomaniak

> Fichier de spécification détaillée. À lire avant de travailler sur ce module. Le cadrage global est dans `../PROMPT.md`.

## Décision
Le serveur est une application **Laravel 13** (PHP ≥ 8.3) hébergée chez **Infomaniak** (hébergement web : SSH, Composer 2, cron, MySQL/MariaDB). Choix fait avec l'exploitant : il connaît Laravel et doit pouvoir maintenir le serveur lui-même. Dossier : `apps/server-laravel`. Budget : **environ CHF 10,91/mois (≈ 11–12 €, ≈ 7 000–8 000 FCFA)**, à confirmer sur la page tarifaire au moment de l'achat. L'ancien serveur en PHP sans framework a été **supprimé** (voir l'historique git) ; son contrat d'API a été conservé tel quel.

## Rôle du serveur
Point de **synchronisation et de sauvegarde**, jamais un prérequis pour vendre. Il relaie les opérations entre les postes et fournit les comptes de la PWA.

## Contraintes
- **Pas de processus persistant** : ni WebSocket, ni Redis, ni file d'attente (`QUEUE_CONNECTION=sync`), ni sessions (`SESSION_DRIVER=array`). Synchronisation par **requêtes HTTP courtes** : envoi des opérations (lots ≤ 500, idempotent) + lecture différentielle par curseur. Temps réel entre postes = **réseau local**.
- **Contrat d'API figé** avec la caisse (chemins à la racine, sans préfixe `/api`) : `/health`, `/auth/*`, `/me`, `/devices/pair`, `/sync/push`, `/sync/pull`, `/admin/*`. Même JSON, mêmes codes d'erreur `{"error":{"code","message"}}`. Il est vérifié par `packages/sync/src/phpContract.test.ts` avec le vrai moteur de synchronisation TypeScript : **tout changement du serveur doit laisser ce test vert sans toucher à la caisse**.
- **Authentification** : mots de passe **Argon2id** (19 Mio, 2 itérations), 12 caractères minimum ; **2FA TOTP obligatoire** pour admin et manager (paquet `pragmarx/google2fa`, code non rejouable, secret chiffré en base) ; jetons d'accès **Sanctum** de 15 minutes ; jeton de **renouvellement rotatif** avec détection de rejeu (toute la session est coupée) ; verrouillage après 5 échecs en 15 minutes ; les **caissiers ne se connectent jamais à la PWA**.
- **Postes** : appairage par code à usage unique (15 min) → clé d'appareil **stockée hachée**, révocable immédiatement.
- **Concurrence sous MySQL** : le numéro de séquence est attribué à l'insertion, pas à la validation ; deux envois simultanés pourraient valider dans le désordre et faire **sauter des opérations** à un poste qui lit entre les deux. Les envois sont donc **sérialisés par un verrou** (`Cache::lock`, réponse 503 `BUSY` + `Retry-After` si le verrou est pris ; le poste réessaie, c'est idempotent).
- **Limitation de débit** : connexions (identifiant et adresse), appairage, envois par poste. `TRUSTED_PROXIES` reste **vide** sauf si l'hébergeur place un proxy devant le site (sinon l'adresse IP se falsifie).
- **Aucune fuite** : erreurs internes génériques (le détail va dans `storage/logs`), en-têtes de sécurité, CORS limité à `CORS_ORIGINS`, `APP_DEBUG=false` en production.
- **Commandes d'exploitation** : `fastfood:install` (clé, migrations, premier administrateur), `fastfood:check` (prérequis), `fastfood:prune` (nettoyage, planifié chaque jour), `fastfood:reset-totp` (dépannage : téléphone perdu), `fastfood:create-user`.
- **Tâche planifiée** : une entrée cron `* * * * * php artisan schedule:run`. Elle est disponible chez Infomaniak ; sans elle, rien ne casse (le nettoyage attend).
- **Migrations** : migrations Laravel, identiques sur MySQL et SQLite.
- **Évolution** : si le serveur devient trop petit, passer sur un VPS sans changer ni l'API ni les clients.

## À faire (non fait)
- **Sauvegardes planifiées** et purge des anciennes opérations ; en attendant, utiliser les sauvegardes de base de données du Manager Infomaniak.
- Essai réel sur l'hébergement Infomaniak (version de MySQL, chemins PHP en ligne de commande, cron, adresse IP vue par l'application).
