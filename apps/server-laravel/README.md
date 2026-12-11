# Serveur Laravel (Infomaniak)

API de **synchronisation** et d'**administration** du logiciel de fast-food. Il n'est **jamais** nécessaire pour vendre : la caisse fonctionne sans lui et rattrape ses envois à la reconnexion. Laravel 13, PHP ≥ 8.3, MySQL/MariaDB (SQLite pour les essais).

Spécification : `fastfood/specs/15-hebergement-serveur.md`. Contrat d'API : `packages/sync/src/phpContract.test.ts`.

## Essais en local (sur votre ordinateur)
Depuis la **racine du dépôt** (voir `LISEZMOI-TESTS-LOCAUX.md`) :
```
pnpm server:install     # composer install
pnpm test:php           # 41 tests sur SQLite
pnpm test:mysql         # mêmes tests + contrat TypeScript sur MySQL/MariaDB
```

## Mise en ligne chez Infomaniak
> Étapes d'après la documentation d'Infomaniak (guides « Installer Laravel » et « Composer »). **Je n'ai pas pu les essayer sur un vrai compte** : les noms de dossiers et les chemins de PHP sont à confirmer dans votre Manager.

1. **Manager Infomaniak** : créer l'hébergement web, choisir **PHP 8.3 ou plus**, créer une base **MySQL** (noter nom, utilisateur, mot de passe, serveur), créer un sous-domaine pour l'API (ex. `api.votredomaine.com`) avec le HTTPS activé.
2. **Dossier racine du site** : il doit pointer sur le dossier **`public/`** de l'application (jamais sur le dossier qui contient `.env`).
3. **Envoyer le code** : Git sur le serveur (SSH) ou envoi du dossier `apps/server-laravel` (sans `vendor/` ni `.env`).
4. **En SSH**, dans le dossier de l'application, avec le PHP 8.3 en ligne de commande (Infomaniak : un chemin du type `/opt/php8.3/bin/php`) :
   ```
   composer install --no-dev --optimize-autoloader
   cp .env.example .env
   ```
5. **Modifier `.env`** : `APP_URL=https://api.votredomaine.com`, `APP_ENV=production`, `APP_DEBUG=false`, `DB_*` (la base créée), `CORS_ORIGINS` (adresse de la PWA). Laisser `TRUSTED_PROXIES` **vide** (voir plus bas).
6. **Installer** :
   ```
   php artisan fastfood:install      # clé, tables, premier administrateur (mot de passe demandé)
   php artisan fastfood:check        # tout doit être ✔ (✘ = à corriger avant de continuer)
   php artisan config:cache && php artisan route:cache
   ```
7. **Tâche planifiée (cron)** dans le Manager, chaque minute : `/opt/php8.3/bin/php /chemin/complet/artisan schedule:run` (chemin complet de PHP exigé par Infomaniak). Sans elle, rien ne casse : seul le nettoyage quotidien attend.
8. **Première connexion** : l'administrateur active la double authentification (obligatoire) avec une application d'authentification.
9. **Appairer les postes** : l'administrateur génère un code (`POST /admin/devices/pairing-code`, valable 15 min, usage unique) ; chaque poste l'échange contre sa clé (`POST /devices/pair`). La clé est révocable (`POST /admin/devices/{id}/revoke`).

### Mettre à jour
```
git pull   # ou renvoyer les fichiers
composer install --no-dev --optimize-autoloader
php artisan migrate --force
php artisan config:cache && php artisan route:cache
```

### Si l'adresse IP vue par l'application est celle d'un proxy
La limitation de débit repose sur l'adresse IP des clients. Si, après l'installation, **un seul mauvais mot de passe verrouille tout le monde**, c'est que l'application voit l'adresse d'un proxy de l'hébergeur : renseignez alors `TRUSTED_PROXIES` avec ses adresses. **Ne mettez jamais `*` sans proxy devant le site** : n'importe qui pourrait alors falsifier son adresse.

### Sauvegardes
Pas encore de sauvegarde planifiée : utilisez les sauvegardes de base de données du Manager Infomaniak en attendant. Chaque caisse garde de toute façon une copie complète de ses données.

## Déploiement automatique (GitHub Actions → Infomaniak)
Le fichier `.github/workflows/deploy-infomaniak.yml` met le serveur en ligne **à chaque fusion sur `main`** qui touche `apps/server-laravel/` (ou à la main : onglet *Actions* → *deploy-infomaniak* → *Run workflow*, avec au besoin un ancien commit ou une étiquette dans « ref » : c'est le **retour arrière**).
Il enchaîne : tests PHP → installation des dépendances de production (sur GitHub, pas sur le serveur) → envoi par `rsync` sur SSH → `migrate --force`, caches, `fastfood:check` → vérification de `/health`. Si un test échoue, rien n'est envoyé. Le dossier `storage/` (**sauvegardes des caisses**, journaux) et le fichier `.env` ne sont **jamais** modifiés ni supprimés.

> **Non essayé sur un vrai compte GitHub/Infomaniak** : la logique d'envoi (exclusions de `rsync`) est vérifiée en local, le reste est à confirmer au premier passage. Vérifiez dans votre Manager Infomaniak que **l'accès SSH est inclus dans votre offre** et que `rsync` est disponible (sinon l'étape d'envoi échoue avec un message clair : demandez alors un remplacement par SFTP).

### Réglages à faire une seule fois
1. **Première installation à la main** (section « Mise en ligne » ci-dessus, étapes 1 à 6) : le déploiement automatique suppose que le site, la base et le fichier `.env` existent déjà sur le serveur.
2. **Clé SSH dédiée au déploiement** (sur votre ordinateur) : `ssh-keygen -t ed25519 -f deploy_infomaniak -C "github-deploy" -N ""`. Ajoutez le **contenu de `deploy_infomaniak.pub`** dans le Manager Infomaniak (hébergement → SSH → clés autorisées). Gardez le fichier privé `deploy_infomaniak` pour l'étape 4, puis supprimez-le de votre ordinateur.
3. **Empreinte du serveur** : `ssh-keyscan -t ed25519 -p 22 <hôte SSH>` (l'hôte et l'utilisateur figurent dans le Manager). Comparez l'empreinte avec celle affichée par Infomaniak avant de la copier : cela empêche qu'un faux serveur se fasse passer pour le vôtre.
4. **Dans GitHub → Settings → Secrets and variables → Actions** :

| Type | Nom | Valeur |
|---|---|---|
| Secret | `INFOMANIAK_SSH_HOST` | hôte SSH (Manager) |
| Secret | `INFOMANIAK_SSH_USER` | utilisateur SSH |
| Secret | `INFOMANIAK_SSH_KEY` | contenu complet de la clé **privée** `deploy_infomaniak` |
| Secret | `INFOMANIAK_SSH_KNOWN_HOSTS` | la ligne obtenue à l'étape 3 |
| Variable | `INFOMANIAK_DEPLOY_PATH` | chemin **absolu** de l'application sur le serveur (le dossier qui contient `artisan`, pas `public/`) |
| Variable | `API_URL` | `https://api.votredomaine.com` |
| Variable (facultatif) | `INFOMANIAK_PHP_BIN` | chemin de PHP 8.3 (défaut `/opt/php8.3/bin/php`) |
| Variable (facultatif) | `INFOMANIAK_PWA_PATH` | dossier du **site de suivi à distance** (la PWA du gérant). Absente : seule l'API est déployée |
| Variable (facultatif) | `INFOMANIAK_SSH_PORT` | port SSH (défaut 22) |

5. **Approbation avant chaque mise en ligne (recommandé)** : Settings → Environments → créer « production » → *Required reviewers* : vous. Le déploiement attendra votre clic.

### Après un déploiement
`fastfood:check` doit afficher ✔ partout (sinon l'étape échoue et le détail est dans le journal de l'action). Si une migration échoue, le code est déjà envoyé : corrigez puis relancez, ou redéployez l'ancien commit.

## Dépannage
| Symptôme | Piste |
|---|---|
| `fastfood:check` signale Argon2id absent | `HASH_DRIVER=bcrypt` dans `.env` (puis recréer les mots de passe : un hachage Argon2id ne se vérifie pas avec bcrypt) |
| Téléphone de l'administrateur perdu | `php artisan fastfood:reset-totp patron` (en SSH) : il réactive la 2FA à la prochaine connexion |
| Réponse 500 « Erreur interne » | le détail est dans `storage/logs/laravel.log` (jamais dans la réponse) |
| Réponse 503 `BUSY` à l'envoi | normal si deux caisses envoient en même temps : la caisse réessaie toute seule |
| Les en-têtes `Authorization` n'arrivent pas | le fichier `public/.htaccess` fourni les transmet ; sinon voir le support Infomaniak (FastCGI) |

## Ce qui a été vérifié (et comment)
- 41 tests Laravel, sur **SQLite et MariaDB 10.11**.
- Contrat TypeScript ↔ Laravel (vrai serveur, vraie installation, deux postes hors ligne puis resynchronisés), sur SQLite et MariaDB.
- Fautes injectées volontairement (clé de poste non vérifiée) : détectées par les deux suites.

## Limites connues
- **Pas d'essai sur Infomaniak** ni sur MySQL 8 (seulement MariaDB 10.11 en local).
- Le fichier `public/.htaccess` est celui de Laravel : non essayé sur Apache ici (essais avec le serveur intégré de PHP).
- Pas de sauvegarde planifiée, pas de purge des anciennes opérations.
- La PWA n'existe pas encore : l'API est prête, aucun écran ne s'y connecte.


## Suivi à distance (la PWA du gérant, partout)
La caisse publie toutes les 4 s (direct) et 12 s (le reste) des instantanés de ses écrans de gestion vers `PUT /sync/snapshot` ; le gérant les lit via `GET /remote/s/{clé}` après connexion nominative + code 2FA (rôles admin, manager, comptable ; **lecture seule**). Rien ne tourne en continu sur l'hébergement : ce sont de simples requêtes courtes.

1. **Site** : créez un sous-domaine (ex. `gerant.votredomaine.sn`) pointant vers un dossier d'hébergement web, HTTPS activé. Renseignez ce dossier dans la variable `INFOMANIAK_PWA_PATH` du dépôt : le déploiement y envoie la PWA compilée et `remote.json` (`{"remoteApi":"https://api.…"}`).
2. **CORS** : dans le `.env` du serveur, `CORS_ORIGINS=https://gerant.votredomaine.sn` (puis `php artisan config:cache`).
3. **Gérant** (et nouveau code d'appairage sans SSH : menu « Appareils » de la PWA, réservé à l'admin) : compte `manager` ou `admin` créé côté serveur ; à la première connexion la PWA affiche un QR code pour activer l'application « Authenticator ».
4. **Caisse** : « Sauvegarde en ligne » activée (même liaison que la sauvegarde). Si la caisse s'éteint ou perd internet, la PWA affiche « Caisse hors ligne depuis HH:MM » (les chiffres datent de ce moment).

Limites : en distance on **consulte** (direct, tickets, sessions, stock, achats, clôtures Z, mobile money) ; valider une fermeture, modifier le menu ou l'équipe se fait sur place. Les instantanés contiennent les données de vente : le serveur doit rester en HTTPS et le compte gérant protégé par son 2FA.
