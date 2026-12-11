# Guide : mettre Dr. Food en ligne chez Infomaniak (GitHub Actions)

Adresses utilisées dans ce guide (les vôtres) :

| Quoi | Valeur |
|---|---|
| Serveur (API Laravel) | `https://api.snddarouminane.sn` |
| PWA du gérant (suivi à distance) | `https://gestion.snddarouminane.sn` |
| Hôte SSH | `oo461x.ftp.infomaniak.com` |
| Utilisateur SSH | `oo461x_dr-food` |

> `<IDENTIFIANT>` = la longue suite de lettres et de chiffres qui suit `/home/clients/` dans le résultat de `pwd` (copiez-la en entier, sans points).
> Ce guide n'a pas été essayé sur un vrai compte : les noms de menus d'Infomaniak peuvent différer légèrement.

## 0. Ce qui est déjà fait chez vous
- Clé SSH `deploy_infomaniak` créée, clé publique installée sur le serveur, test `connexion ok` réussi.
- Les 4 **secrets** GitHub : `INFOMANIAK_SSH_HOST`, `INFOMANIAK_SSH_USER`, `INFOMANIAK_SSH_KEY`, `INFOMANIAK_SSH_KNOWN_HOSTS`.
- Le site `api.snddarouminane.sn` et le site `gestion.snddarouminane.sn`.

## 1. Chez Infomaniak
1. **Base MySQL** : Manager › votre hébergement › Bases de données › créer une base. Notez le **nom**, l'**utilisateur**, le **mot de passe** et le **serveur** (l'adresse du serveur MySQL est affichée là : ce n'est pas toujours `127.0.0.1`).
2. **PHP 8.3 ou plus** sur l'hébergement. Vérifiez : `ssh … "ls /opt"` doit lister un dossier `php8.3` (ou plus récent).
3. **HTTPS actif** sur `api.snddarouminane.sn` et sur `gestion.snddarouminane.sn`.
4. **Dossier racine du site API** : `api.snddarouminane.sn` doit pointer vers
   `/home/clients/<IDENTIFIANT>/sites/api.snddarouminane.sn/app/public`
   (réglage « Dossier racine » / « Répertoire cible » du site dans le Manager). Jamais vers le dossier qui contient le fichier `.env`.
5. Le site `gestion.snddarouminane.sn` garde son propre dossier tel quel.

## 2. Variables GitHub (onglet **Variables**, pas Secrets)
Dépôt › Settings › Secrets and variables › Actions › onglet **Variables** › New repository variable :

| Variable | Valeur |
|---|---|
| `API_URL` | `https://api.snddarouminane.sn` |
| `INFOMANIAK_DEPLOY_PATH` | `/home/clients/<IDENTIFIANT>/sites/api.snddarouminane.sn/app` |
| `INFOMANIAK_PWA_PATH` | `/home/clients/<IDENTIFIANT>/sites/gestion.snddarouminane.sn` |
| `INFOMANIAK_PHP_BIN` *(si besoin)* | `/opt/php8.3/bin/php` (valeur par défaut) |

⚠️ Le déploiement **efface tout ce qui n'est pas dans le projet** dans `INFOMANIAK_DEPLOY_PATH` et `INFOMANIAK_PWA_PATH`. Ce sont des dossiers dédiés : n'y laissez rien d'autre. Le dossier `storage/` et le fichier `.env` du serveur ne sont jamais touchés.

Recommandé : Settings › Environments › créer « production » › *Required reviewers* : vous. Chaque mise en ligne attend alors votre clic « Approve ».

## 3. Premier déploiement (il échouera à une étape : c'est normal)
1. Les workflows ne s'exécutent que sur la branche **`main`** : fusionnez la branche de travail dans `main` (ou lancez à la main : onglet Actions › `deploy-infomaniak` › Run workflow, en indiquant la branche dans « ref »).
2. Le workflow teste, envoie les fichiers, puis s'arrête avec **« .env absent sur le serveur »**. Les fichiers sont déjà sur le serveur : passez à l'étape 4.

## 4. Première installation sur le serveur (une seule fois)
Connectez-vous en SSH (PowerShell, dans le dossier de la clé) :

```
ssh -i deploy_infomaniak oo461x_dr-food@oo461x.ftp.infomaniak.com
cd /home/clients/<IDENTIFIANT>/sites/api.snddarouminane.sn/app
cp .env.example .env
nano .env
```

Dans `.env`, renseignez :
- `APP_URL=https://api.snddarouminane.sn`
- `APP_ENV=production`, `APP_DEBUG=false`
- `DB_HOST`, `DB_DATABASE`, `DB_USERNAME`, `DB_PASSWORD` : ceux de la base créée à l'étape 1
- `CORS_ORIGINS=https://gestion.snddarouminane.sn`
- laissez `TRUSTED_PROXIES` **vide**

Enregistrez (Ctrl+O, Entrée, Ctrl+X), puis :

```
/opt/php8.3/bin/php artisan fastfood:install     # clé, tables, premier administrateur (mot de passe demandé)
/opt/php8.3/bin/php artisan fastfood:check       # tout doit être ✔
```

Notez bien le mot de passe de l'administrateur (gestionnaire de mots de passe).

## 5. Relancer le déploiement
Onglet Actions › `deploy-infomaniak` › **Re-run all jobs** (ou Run workflow). Il doit aller jusqu'au bout et finir par « API en ligne ». Vérifiez à la main :

`https://api.snddarouminane.sn/health` doit répondre `{"status":"ok",…}`.

Ensuite, chaque fusion dans `main` qui touche le serveur ou l'interface remet tout en ligne automatiquement. Pour revenir en arrière : Run workflow avec, dans « ref », un ancien commit ou une étiquette.

## 6. Tâche planifiée (facultatif)
Manager › Tâches planifiées (cron), chaque minute :
`/opt/php8.3/bin/php /home/clients/<IDENTIFIANT>/sites/api.snddarouminane.sn/app/artisan schedule:run`
Sans elle, rien ne casse : seul le nettoyage quotidien attend.

## 7. Relier la caisse au serveur en ligne
1. Ouvrez `https://gestion.snddarouminane.sn`, connectez-vous avec l'administrateur et activez la double authentification (QR code à scanner avec une application « Authenticator »).
2. Menu « Appareils » : générez un **code d'appairage** (valable 15 min, usage unique).
3. Sur la caisse : Réglages › Sauvegarde en ligne › adresse du serveur `https://api.snddarouminane.sn` + le code. La caisse affiche « Copie en ligne active ».
4. Notez la **clé de récupération** affichée : sans elle, la copie en ligne est inutilisable.
5. Créez ensuite les comptes gérants côté serveur (menu « Équipe » de la PWA).

### Qui décide de quoi
- **Le gérant, en ligne** (`gestion.snddarouminane.sn`) : menu (catégories, produits, prix, options), articles de stock (nom, unités, seuil), équipe et réglages. Les caisses reçoivent ces changements à leur prochaine synchronisation (environ une minute).
- **Achats et réceptions** : le gérant les saisit en ligne ; le serveur les enregistre tout de suite (fournisseurs, bons de livraison, paiement, date limite), calcule le stock affiché, et ajoute les entrées au journal que chaque caisse reçoit. Aucune caisse n'a besoin d'être allumée.
- **La caisse** : ventes, tickets, sessions, pertes et inventaires. Cela remonte vers le serveur ; le gérant le voit.
- Quand la caisse est reliée au serveur, ses écrans Menu et Stock ne servent plus à créer ou modifier : le message « se gère en ligne » s'affiche. La mise en rupture d'un produit reste possible à la caisse.
- Sans internet, la caisse continue de vendre avec la dernière copie reçue.

## 8. Mises à jour futures
Après chaque nouvelle version : fusion dans `main` → le workflow fait tout (tests, envoi, migrations, vérification). Rien à faire en SSH, sauf si le message d'erreur le demande.

## 9. Problèmes fréquents
| Message | Que faire |
|---|---|
| `Réglages manquants : …` | une variable ou un secret manque ; ajoutez-le (étape 2) |
| `Permission denied (publickey)` à « Préparer SSH » | la clé publique n'est pas dans `~/.ssh/authorized_keys` du serveur, ou le secret `INFOMANIAK_SSH_KEY` est incomplet (il faut les lignes `BEGIN`/`END`) |
| `Host key verification failed` | `INFOMANIAK_SSH_KNOWN_HOSTS` est incorrect : refaites `ssh-keyscan -t ed25519 oo461x.ftp.infomaniak.com` et collez la ligne **sans** `#` |
| `rsync: command not found` | `rsync` n'est pas disponible chez Infomaniak : dites-le-moi, je passe à un envoi par SFTP |
| `.env absent sur le serveur` | normal au premier passage : faites l'étape 4 |
| `migrate` échoue | lisez le message dans le journal de l'action : souvent un mauvais `DB_*` dans `.env` |
| `/health` ne répond pas / 404 | le « Dossier racine » du site n'est pas `…/app/public` |
| Erreur 500 | le détail est dans `storage/logs/laravel.log` sur le serveur |
| `migrate` à relancer après une mise à jour | le déploiement s'en charge ; les achats en ligne ont besoin de 3 nouvelles tables (créées par `migrate`) |
| `fastfood:check` signale Argon2id absent | `HASH_DRIVER=bcrypt` dans `.env`, puis recréez les mots de passe |
| Le téléphone du gérant affiche « Connexion perdue » | sur la PWA en ligne, ce n'est pas lié ; vérifiez l'adresse `https://gestion.snddarouminane.sn` et la connexion internet |

## Obtenir l'installateur Windows du poste caisse

L'installateur ne se compile pas sur Linux : GitHub le construit sur une machine Windows.

1. GitHub → **Actions** → **build-desktop** → **Run workflow** (choisissez la branche), puis attendez la fin (environ 10 à 20 minutes la première fois).
2. Ouvrez l'exécution terminée → en bas, **Artifacts** → téléchargez **dr-food-caisse-windows** (fichier zip contenant l'installateur `.exe`).
3. Sur le PC de la caisse, lancez l'installateur. Il n'est **pas signé** : Windows affiche « Windows a protégé votre PC » → cliquez **Informations complémentaires** puis **Exécuter quand même**.

Cette compilation n'a pas encore été essayée sur GitHub : si elle échoue, envoyez le texte de l'erreur pour la corriger.

## Mises à jour de la caisse (automatiques)

Les caisses installées vérifient seules s'il existe une nouvelle version (au démarrage, puis régulièrement) et proposent **Mettre à jour maintenant** (menu ⋮ → *Version et mises à jour*).

**Réglages à faire une seule fois**

1. GitHub → *Settings* → *Secrets and variables* → *Actions* → **New repository secret** : nom `TAURI_SIGNING_PRIVATE_KEY`, valeur = tout le contenu du fichier `updater.key` qui vous a été remis. **Ne le perdez jamais et ne le publiez jamais** : sans lui, les caisses existantes n'accepteront plus de mises à jour.
2. Variable `PWA_URL` (onglet *Variables*) : adresse du site de la PWA, ex. `https://gestion.snddarouminane.sn`.
3. Les autres réglages (SSH, `INFOMANIAK_PWA_PATH`) sont ceux du déploiement du site.

**Publier une nouvelle version**

1. *Actions* → **build-desktop** → *Run workflow* → indiquez le numéro (ex. `0.2.0`, toujours plus grand que le précédent) et, si vous voulez, les nouveautés.
2. À la fin, l'installateur et `latest.json` sont déposés dans le dossier `releases` du site. Les caisses voient la mise à jour au prochain contrôle.

Une caisse installée avant cette fonction doit être **réinstallée une fois** pour recevoir le système de mise à jour. Le déploiement du site (`deploy-infomaniak`) ne touche pas au dossier `releases`.
