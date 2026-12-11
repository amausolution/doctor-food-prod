# Tester le projet sur votre ordinateur

> Ce qu'il y a à tester pour l'instant : **la logique du logiciel** (caisse, ventes, stock, synchronisation, serveur), par des **tests automatiques**. Il n'y a **pas encore d'écran** à cliquer : l'interface de la caisse et la PWA ne sont pas écrites. Un test réussi affiche des lignes vertes ; un test raté affiche l'erreur à me copier.

## 1. Récupérer le bon code (GitHub Desktop)
Le travail est sur la branche **`claude/zealous-mendel-f1ueu7`**, pas sur `main` (aucune demande de fusion n'a été créée).
1. Ouvrir le projet dans GitHub Desktop → bouton **Fetch origin**.
2. En haut : **Current Branch** → choisir `claude/zealous-mendel-f1ueu7`.
3. Si GitHub Desktop propose **Pull origin**, cliquer dessus.

## 2. Installer les outils (une seule fois)
| Outil | Où | Remarque |
|---|---|---|
| **Node.js 22 LTS** (22.13 ou plus) | https://nodejs.org | Obligatoire. Rouvrir le terminal après l'installation. |
| **pnpm** | dans un terminal : `corepack enable` puis `corepack prepare pnpm@10.28.0 --activate` | Si `corepack` refuse : `npm install -g pnpm@10.28.0` |
| **PHP 8.3+** et **Composer** | Fournis par **Laragon** (menu PHP → Version pour passer à 8.3 ou plus) | **Facultatif** : seulement pour tester le serveur. Voir l'étape 5. |

## 3. Ouvrir un terminal dans le projet
GitHub Desktop → menu **Repository** → **Open in Command Prompt** (ou PowerShell).

## 4. Lancer les tests de la logique
```
pnpm check:local
pnpm install
pnpm test
```
- `pnpm check:local` dit ce qui manque sur votre ordinateur et comment le corriger.
- `pnpm install` télécharge les dépendances (une minute).
- `pnpm test` doit se terminer sans « failed ». Résultat attendu :
  - **79 tests** (calculs : FCFA, TVA, menus, stock, recettes, session de caisse),
  - **57 tests** (base de données, tickets, stock, inventaire),
  - **20 tests** (synchronisation entre deux postes). *Sans PHP, ou avant `pnpm server:install` (étape 5), 4 de ces 20 sont « skipped » (ignorés) : c'est normal.*
- Un message jaune « ExperimentalWarning: SQLite » est normal.

## 5. (Facultatif) Tester le serveur Laravel — avec Laragon
Le serveur est une application **Laravel 13** (PHP 8.3 ou plus) dans `apps/server-laravel`. **Vous n'avez pas à configurer le PATH** : le projet trouve tout seul PHP et Composer (Laragon, XAMPP, WAMP…). Dans PowerShell, **à la racine du projet** :
```powershell
git pull            # (ou « Pull origin » dans GitHub Desktop) pour avoir la dernière version
pnpm check:local
```
- La ligne PHP doit afficher `✔`, éventuellement avec « trouvé hors du PATH : …\php.exe » : c'est normal.
- **PHP 8.3 ou plus est exigé** par Laravel 13. Si votre PHP de Laragon est plus ancien : menu Laragon → **PHP** → **Version** → choisir 8.3 ou plus (Laragon sait télécharger les versions), puis relancer `pnpm check:local`.
- Si la ligne PHP affiche `✘ introuvable` : lancez cette recherche et copiez-moi le résultat :
```powershell
Get-ChildItem C:\,D:\,E:\ -Recurse -Filter php.exe -ErrorAction SilentlyContinue | Select-Object -First 10 FullName
```
  puis indiquez le chemin trouvé : `$env:PHP_BIN = "C:\chemin\trouvé\php.exe"` et relancez `pnpm check:local`.
- Si une extension est signalée manquante (souvent `sodium`) : menu Laragon → **PHP** → **Extensions** → cocher l'extension.

**Installer les dépendances du serveur (une fois, quelques minutes)** :
```powershell
pnpm php:fix            # active dans php.ini les extensions nécessaires (zip, curl…) ; copie de sécurité faite avant
pnpm check:local        # tout doit être ✔
pnpm server:install
```
- **Si le message « The zip extension and unzip/7z commands are both missing » apparaît** : l'extension `zip` n'est pas activée dans le PHP de Laragon. Composer télécharge alors chaque paquet par un clone Git, ce qui est **extrêmement lent**. Faites **Ctrl+C**, lancez `pnpm php:fix` (ou Laragon → menu PHP → Extensions → cocher `zip`), puis relancez `pnpm server:install`. Pour libérer l'espace pris par les clones déjà faits : `node scripts/run-composer.mjs clear-cache`.
- `pnpm server:install` refuse désormais de démarrer tant que `zip` est absent, pour éviter ce piège.
**Tester** :
```powershell
pnpm test:php        # tests du serveur Laravel sur SQLite : attendu « 41 passed »
pnpm test            # tests TypeScript : 79 + 57 + 20, sans « skipped » (le contrat TypeScript ↔ Laravel y est inclus)
```
**Tester sur le MySQL de Laragon** (cliquez d'abord sur « Démarrer tout » dans Laragon) :
```powershell
pnpm test:mysql      # utilisateur root, mot de passe vide : le réglage par défaut de Laragon
```
Il crée des bases temporaires (`ff_laravel_test`, `ff_c_…`), lance les tests du serveur **et** le test de contrat sur MySQL, puis les supprime ; vos bases ne sont pas touchées. Si votre MySQL a un mot de passe ou un autre utilisateur :
```powershell
$env:FF_TEST_MYSQL_USER = "mon_utilisateur"; $env:FF_TEST_MYSQL_PASS = "mon_mot_de_passe"
pnpm test:mysql
```

### Voir le serveur tourner sur le MySQL de Laragon (essai à la main)
```powershell
mysql -uroot -e "CREATE DATABASE fastfood CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
```
(Si la commande `mysql` n'est pas reconnue, créez la base `fastfood` avec HeidiSQL, fourni avec Laragon.) Puis :
1. Copiez `apps\server-laravel\.env.example` en `apps\server-laravel\.env` et réglez : `APP_ENV=local`, `APP_DEBUG=true`, `APP_URL=http://127.0.0.1:8080`, `DB_DATABASE=fastfood`, `DB_USERNAME=root`, `DB_PASSWORD=` (vide).
2. Installez et créez l'administrateur :
```powershell
pnpm server:artisan fastfood:install --admin-user=patron --admin-pass="Cheval-agrafe-batterie-42"
pnpm server:artisan fastfood:check
```
3. Lancez le serveur :
```powershell
pnpm server:artisan serve --port=8080
```
Ouvrez http://127.0.0.1:8080/health : `{"status":"ok",…}`. À la première connexion, le compte administrateur doit activer la double authentification (obligatoire). Pour recommencer : supprimez la base `fastfood` puis recréez-la.

## 5 bis. Voir et essayer la caisse (écrans)
Après `git pull` (GitHub Desktop → *Fetch / Pull*), dans PowerShell, à la racine du projet :
```powershell
pnpm install
pnpm demo
```
La commande compile l'interface puis affiche une adresse du type `http://127.0.0.1:4780/?t=…` : **ouvrez-la dans Chrome ou Edge** (copiez l'adresse en entier, elle contient un jeton propre à ce lancement). Au premier lancement, des données de démonstration sont créées. Comptes d'essai (à changer avant l'ouverture réelle) :

| Qui | Rôle | Code PIN |
|---|---|---|
| Awa | caissière | 1111 |
| Moussa | caissier | 2222 |
| Fatou | manager | 1234 |
| Ibrahima | cuisine | 3333 |

Au premier lancement, le menu de démonstration est celui des maquettes Dr. Food (burgers, chawarma, poulet…) complété de spécialités sénégalaises : sandwichs (dibi, poulet yassa, thon, merguez, omelette), pizzas en deux tailles, dibi et brochettes, pastels, jus locaux (bissap, gingembre, bouye, tamarin), café Touba, thiakry, 5 menus et des suppléments, avec stock et recettes. Chaque plat affiche sa **composition** (ex. sandwich thon : baguette, thon, mayonnaise, salade, tomate, oignon, cornichons) et propose « Sans salade », « Sans piment », « Avec moutarde »… selon ses ingrédients, aussi pour chaque élément d'un menu ; les demandes s'affichent en cuisine. **Les prix sont des repères à ajuster** dans Gestion → Menu : je n'ai pas trouvé de tarifs fiables de fast-foods dakarois en ligne. Pour repartir de zéro (nouveau menu, nouveaux comptes), supprimez le fichier `%APPDATA%\sn.fastfood.caisse\caisse.sqlite` avant de relancer.

À essayer : ouvrir la caisse (comptage des coupures) → vendre un hamburger avec fromage → payer en espèces (rendu de monnaie) → payer un menu en Wave (référence) → « Commande téléphone » avec le client `77 123 45 67` → ouvrir **l'écran Cuisine dans un deuxième onglet** (connexion Ibrahima) → faire avancer la commande → l'encaisser dans « Tickets » (ou « Livraisons ») → « Entrée / sortie » (demande le PIN d'un manager) → Clôturer (la fermeture attend la validation d'un manager, voir ci-dessous) → écran Gestion avec Fatou.

Les données sont dans `%APPDATA%\sn.fastfood.caisse\caisse.sqlite` (supprimez ce fichier pour repartir de zéro). Aucune imprimante n'est branchée à ce stade : les tickets s'affichent à l'écran (même texte que sur le papier).

**Remises et remboursements :** dans la commande, « Ajouter une remise » (en % ou en FCFA, avec un motif). Jusqu'à 10 % la caissière agit seule ; au-delà, le PIN d'un manager est demandé (seuil réglable dans Gestion → Réglages, 100 = jamais). Dans « Tickets », un ticket payé se rembourse avec « Rembourser » : motif obligatoire, validation d'un manager, l'argent repart par les moyens d'origine (espèces prises dans le tiroir ; Wave / Orange Money à renvoyer depuis l'application de l'opérateur), un ticket d'avoir `AV-…` s'imprime, et le ticket d'origine reste dans l'historique avec le statut « Remboursé ». Le Z reprend remises, remboursements et ventes nettes.

**Fermeture de caisse en deux temps :** la caissière compte les espèces et clique sur « Clôturer la caisse » : le comptage est figé et une **fiche provisoire « NON VALIDÉE »** s'imprime. Un manager doit ensuite **valider** : soit sur le poste caisse (bouton « Valider (manager) », il saisit son code PIN), soit depuis la PWA (Gestion → « Fermetures à valider »). À la validation seulement, le **Z définitif** (avec son numéro) est créé et imprimé sur le poste caisse, et le bouton « Valider » disparaît du poste, même si la validation a été faite ailleurs. Un manager qui ferme sa propre caisse ferme et valide d'un coup. On peut ouvrir la caisse du lendemain même si la veille attend sa validation : un bandeau le rappelle. Une fois la caisse ouverte, vous arrivez directement sur la prise de commande. L'écran Tickets ne montre que les tickets de la caisse en cours.

Tests automatiques avec vrai navigateur (Chrome/Edge doit être installé) : `pnpm --filter @fastfood/web test`. Les captures d'écran sont enregistrées dans `apps\web\e2e\screenshots`.

## 5 ter. Le programme Windows (Tauri)
Le programme Windows s'ouvre **en plein écran** (Alt+F4 pour quitter). Pour l'ouvrir en fenêtre normale pendant les essais : `$env:FF_WINDOWED=1; pnpm desktop:dev`.
C'est la même caisse, dans une vraie fenêtre Windows : le programme lance son serveur local en arrière-plan (adresse et jeton aléatoires à chaque démarrage, joignable seulement depuis ce PC), ouvre la fenêtre, et arrête tout à la fermeture. Les données sont dans `%APPDATA%\sn.fastfood.caisse\caisse.sqlite`.

**À installer une seule fois** (c'est ce qui n'a pas pu être vérifié sur Windows depuis mon environnement) :
1. **Rust** : https://rustup.rs (choisir l'installation par défaut).
2. **Outils de compilation Visual Studio** : https://visualstudio.microsoft.com/fr/visual-cpp-build-tools/ → cocher « Développement Desktop en C++ ».
3. **WebView2** : déjà présent sur Windows 11 et sur Windows 10 à jour.
Fermez puis rouvrez PowerShell, puis :
```powershell
pnpm install
pnpm desktop:dev      # fenêtre de test (la 1re compilation Rust dure 5 à 10 min)
pnpm desktop:build    # crée l'installateur .exe dans apps\desktop\src-tauri\target\release\bundle\nsis
```
**Si « Accès refusé » ou « port déjà utilisé » apparaît** : une ancienne fenêtre de la caisse est encore ouverte (ou son programme `node.exe` annexe). Fermez la fenêtre « Caisse Fast-Food », puis, si l'erreur persiste, dans PowerShell : `taskkill /F /IM caisse.exe` puis `taskkill /F /IM node.exe` (cela ferme aussi vos autres programmes Node éventuels), et relancez. Les versions récentes arrêtent le serveur annexe toutes seules deux secondes après la fermeture de la caisse.

L'installateur embarque Node.js (environ 150 Mo) : l'ordinateur de la caisse n'a rien d'autre à installer.

Ce qui a été vérifié depuis mon environnement (Linux) : la compilation Rust, le démarrage du serveur annexe par Tauri, l'affichage de l'écran de connexion dans la fenêtre, l'arrêt du serveur à la fermeture. **Pas encore vérifié : Windows lui-même, l'installateur NSIS, l'imprimante et le tiroir-caisse.**

### Brancher l'imprimante thermique (USB) et le tiroir-caisse
1. Branchez l'imprimante en USB et **installez son pilote Windows** (CD ou site du fabricant) : elle doit apparaître dans *Paramètres → Imprimantes*.
2. Branchez le **tiroir-caisse sur la prise de l'imprimante** (câble RJ11/RJ12). Il s'ouvrira tout seul après chaque vente en espèces.
3. Dans la caisse, ouvrez la session, cliquez sur le bouton **🖨** en haut, choisissez l'imprimante (le PIN d'un manager est demandé), puis « Essai + ouvrir le tiroir ».
Le ticket part en commandes ESC/POS « brutes » : cela marche avec la plupart des imprimantes thermiques 58 ou 80 mm (Epson, Xprinter, Sunmi, etc.). **Xprinter :** installez le pilote « Xprinter » (ou « Generic / Text Only » si vous n'en avez pas). Si les accents sortent mal, essayez dans la fenêtre 🖨 la table « CP850 », puis « CP437 », puis « Sans accents », avec « Imprimer un ticket d'essai » à chaque fois. Si le tiroir ne s'ouvre pas, essayez la broche « 5 ». Dites-moi le modèle exact (ex. XP-80C, XP-N160I) et ce qui sort. **Ce point n'est pas vérifié sur du vrai matériel.** Si une vente est faite pendant que l'imprimante est éteinte, la vente reste valable et le ticket peut être réimprimé depuis « Tickets du jour ».

## 5 quater. Tester la PWA (gérant, puis cuisine) avec le poste caisse
La PWA (gestion + cuisine) et le poste caisse sont **deux applications séparées** qui, en essai local, partagent la même base (`%APPDATA%\sn.fastfood.caisse\caisse.sqlite`, la même que celle du programme Windows). Ouvrez **deux terminaux PowerShell** à la racine du projet :
```powershell
pnpm demo:desktop     # terminal 1 : le poste caisse (adresse affichée, port 4780)
pnpm demo:pwa         # terminal 2 : la PWA (adresse affichée, port 4781)
```
Chaque commande affiche sa propre adresse `http://127.0.0.1:…/?t=…` : ouvrez la 1re pour la caisse, la 2e pour la PWA (dans Chrome ou Edge, des onglets ou des fenêtres différents). Si un port est déjà pris par une ancienne instance, le suivant est choisi automatiquement (fermez les anciennes fenêtres avec Ctrl+C). Dans Chrome/Edge, l'icône « Installer » de la barre d'adresse permet d'installer la PWA comme une application.

**Une seule base pour tout.** `pnpm demo:desktop`, `pnpm demo:pwa` et le programme Windows utilisent maintenant le **même fichier** (affiché à l'ouverture : « Base : … »). Une vente faite à la caisse apparaît donc dans la PWA, sans rien faire de plus. Si la PWA est vide, vérifiez que la ligne « Base : » est la même dans les deux fenêtres (sinon l'une a été lancée avec `--db`).

**Qui entre où :** la caisse n'accepte que Awa, Moussa et Fatou ; la PWA n'accepte que Fatou (gérant) et Ibrahima (cuisine).

**Scénario à dérouler :**
1. *Caisse* (Awa, 1111) : ouvrir la caisse, vendre un menu avec « sans salade », une commande téléphone.
2. *PWA, cuisine* (Ibrahima, 3333) : la commande apparaît avec ses retraits ; faire avancer « Commencer » → « Prête » → « Remise au client ».
3. *PWA, gérant* (Fatou, 1234) : Gestion → Tableau de bord (chiffre d'affaires), Stock (le stock a baissé), Menu (désactiver une boisson : elle devient « Épuisée » à la caisse en 10 s au plus), Stock → réception de marchandises, Équipe (créer un compte), Réglages (message de ticket).
4. *Caisse* : Fermer la caisse. *PWA, gérant* : Gestion → « Fermetures à valider » → Valider ; sur la caisse le bouton « Valider (manager) » disparaît tout seul.

## 5 quinquies. Essayer la PWA sur votre iPhone (même Wi-Fi) et la cuisine sur tablette

**Sur l'iPhone, le PC et l'iPhone doivent être sur le même Wi-Fi.** Dans PowerShell, à la racine du projet :
```powershell
pnpm demo:pwa:phone
```
La fenêtre affiche une ligne **« Sur le téléphone (même Wi-Fi) : http://192.168.x.x:4781/?t=… »**. Ouvrez cette adresse dans **Safari** sur l'iPhone, connectez-vous (Fatou, 1234). Le téléphone **reste connecté** (30 jours par défaut, réglable dans Gestion → Réglages). Pour l'avoir comme une application : bouton Partager → « Sur l'écran d'accueil ».
- À la première ouverture, Windows demande d'autoriser Node.js : choisissez **« Réseaux privés »** (jamais « publics »).
- Seuls les appareils du réseau privé (192.168.x.x, 10.x.x.x, 172.16-31.x.x) sont acceptés ; rien n'est exposé sur internet.
- Limite : sur iPhone, l'installation « application » complète (hors ligne, notifications) exige une adresse **https**. En Wi-Fi local on teste donc l'écran et la connexion durable, pas le mode hors ligne. Pour tester depuis la 4G ou avec https, il faudra le serveur en ligne (décision A/B).
- Si l'iPhone n'atteint pas le PC : le Wi-Fi « invité » de certaines box isole les appareils ; utilisez le Wi-Fi principal.

**Cuisine sur tablette sans internet.** Le poste caisse (Tauri ou `pnpm demo:desktop`) ouvre aussi, sur le port 4790, un accès réservé à l'écran de cuisine. Dans la caisse : menu **Caisse ▾ → « Cuisine sur tablette »** : l'adresse et le QR code s'affichent. Sur la tablette (même Wi-Fi) : scannez, connectez-vous avec le compte cuisine (Ibrahima, 3333). Seuls les comptes cuisine entrent ; ni caisse ni chiffres n'y sont accessibles. Pour couper cet accès : `--lan 0`.

## 5 sexies bis. Premier lancement : l'assistant d'installation

Sur une caisse **sans données**, un assistant s'affiche avant la connexion :
- **Nouvelle installation** : nom du restaurant (imprimé sur les tickets), téléphone, adresse, compte du **gérant** (nom + PIN 4 à 8 chiffres, confirmé) et, au choix, le **menu Dr. Food** avec stock à zéro. Aucune donnée fictive (pas de caissier d'essai, pas de clients). Caissiers, cuisine, imprimante et sauvegarde en ligne se règlent ensuite (Équipe, Caisse → Imprimante, Caisse → Sauvegarde en ligne).
- **Restaurer depuis le serveur** (voir ci-dessous).
- **Essai avec données de démonstration** : comptes Awa/Moussa/Fatou/Ibrahima, à ne jamais utiliser en service.

Une fois la caisse installée, l'assistant ne peut plus rien écraser. Les commandes `pnpm demo*` passent `--demo` : elles créent directement les données de démonstration (comme avant).

## 5 sexies ter. Tester la synchronisation en local (sans Infomaniak)

1. Une fois : `pnpm server:install` (dépendances PHP).
2. **Fenêtre 1** — serveur d'essai : `pnpm cloud:local` → http://127.0.0.1:8088 (base SQLite jetable dans `.data/cloud-local`). **Avec MySQL (Laragon, base déjà créée, ex. `dr-food`)** : `pnpm cloud:local --mysql dr-food` (utilisateur `root` sans mot de passe par défaut ; sinon variables `MYSQL_USER`, `MYSQL_PASS`). `pnpm cloud:code --mysql dr-food` donne alors le code d'appairage pour cette base.
3. **Fenêtre 2** — la caisse : `pnpm demo:desktop`, connectez-vous (Fatou 1234), menu **Caisse → Sauvegarde en ligne**.
4. **Fenêtre 3** — `pnpm cloud:code` donne un code ; saisissez `http://127.0.0.1:8088` + le code → « Relier ce PC » → « Sauvegarder maintenant » (doit afficher « copie en ligne ✔ ») et « Synchroniser ».
5. **Deuxième poste** (pour voir le menu et le stock voyager) : `pnpm --filter @fastfood/caisse-server start --demo --mode all --port 4802 --db .data/poste2.sqlite --lan 0`, même procédure avec un nouveau `pnpm cloud:code`. Changez un prix ou faites un achat sur un poste, cliquez « Synchroniser » sur les deux : l'autre poste le reçoit.
6. **Simuler la perte du PC** : arrêtez tout, supprimez le dossier de données de la caisse, relancez `pnpm start` (sans `--demo`) → l'assistant → « Restaurer depuis le serveur » avec un nouveau `pnpm cloud:code`.

Vérifié ici avec deux caisses en démo contre ce serveur : appairage, envoi, réception (stock d'un achat et prix d'un article modifiés sur A, retrouvés sur B).

## 5 sexies. Sauvegarde en ligne (ne jamais perdre les données)

La caisse garde ses données sur le PC (fichier `caisse.sqlite`). Pour ne rien perdre si le PC tombe en panne ou est volé :

1. **Copie locale automatique** : toutes les 2 h et à chaque fin de journée (validation du Z), dans le dossier `sauvegardes` à côté de la base (les 14 dernières).
2. **Copie en ligne** (serveur Laravel, Infomaniak) : la même copie est envoyée au serveur (30 conservées), avec vérification d'empreinte. La synchronisation (menu, stock, caisse) tourne en plus chaque minute quand internet est là. **Sans internet, tout continue à fonctionner** ; l'envoi reprend tout seul.
3. **Relier la caisse** : sur le serveur, `php artisan fastfood:pairing-code pos` donne un code (15 min, usage unique). Sur la caisse : menu **Caisse → Sauvegarde en ligne** (ou PWA : Réglages) → adresse du serveur + code → **Relier ce PC**. Le bouton **Sauvegarder maintenant** force une copie ; l'écran indique la dernière copie et alerte si le PC n'est pas relié.
4. **Nouveau PC après une perte** : au premier lancement, l'**assistant** propose « Restaurer depuis le serveur » : adresse du serveur + code d'appairage frais, puis la caisse télécharge la dernière copie, remplace sa base et redémarre toute seule. (En ligne de commande : `pnpm --filter @fastfood/caisse-server start --restore-cloud https://api.votredomaine.com --code XXXXXXXX`.) La base est remplacée par la dernière copie ; l'ancienne base éventuelle est gardée à côté. Relancer la caisse.

Vérifié ici : test automatique contre un **vrai serveur Laravel** (vente espèces + Wave → copie → nouveau PC → ventes, paiements, menu, stock et session retrouvés). **Non vérifié** : un vrai hébergement Infomaniak, un vrai PC Windows ; et la synchronisation continue ne réplique pas encore toutes les données entre deux postes (elle sert surtout à la reprise : la copie complète est la vraie protection).

## 6. Mettre en ligne chez Infomaniak
Voir `apps/server-laravel/README.md` (étapes SSH, Composer, cron, sauvegardes). **Ne le faites qu'après les essais locaux ci-dessus.**

## 7. Si quelque chose échoue
Copiez-moi **le texte exact** de l'erreur (les lignes qui commencent par `×` ou `FAIL`) et dites-moi votre version de Windows. Les problèmes les plus probables : Node trop ancien, PHP sans ses extensions, ou un antivirus qui bloque `pnpm install`.

## 5 sexies quater — Suivi à distance (la PWA du gérant partout)
Le gérant consulte sa caisse depuis n'importe où, via le serveur Laravel : la caisse y publie des « instantanés » (toutes les 4 s le direct, 12 s le reste) et la PWA les lit après connexion identifiant + mot de passe + code 2FA.
- **Test automatique** (vrai Laravel + vrai navigateur, connexion et activation du 2FA comprises) : `pnpm --filter @fastfood/web build` puis `pnpm --filter @fastfood/web exec vitest run e2e/remote.test.ts`.
- **À la main** : `pnpm cloud:local` (serveur Laravel local), reliez la caisse (Sauvegarde en ligne), puis servez `apps/web/dist` sur un autre port avec un fichier `remote.json` contenant `{"remoteApi":"http://127.0.0.1:8088"}` et mettez cette adresse dans `CORS_ORIGINS` du serveur.
- En production : voir `apps/server-laravel/README.md`, section « Suivi à distance ».
- Lecture seule à distance : valider une fermeture, modifier le menu ou l'équipe se fait sur place.

## 5 sexies quinquies — Nouveautés de gestion (à essayer)
- **Remboursement partiel** : Tickets → un ticket payé → « Rembourser » → réglez la quantité de chaque ligne (tout est coché par défaut). Un ticket peut avoir plusieurs avoirs, jamais plus que le payé ; l'argent repart au prorata des moyens de paiement d'origine ; le stock est remis ou perdu au prorata des lignes remboursées.
- **Refus d'une fermeture** : Fermetures à valider → « Refuser (demander un recomptage) » + motif. La fermeture ne peut plus être validée tant que le caissier n'a pas recompté (nouveau total + commentaire). Refus et recomptages restent dans le journal.
- **Inventaire** : Gestion → Stock → onglet « Inventaire » : saisir les quantités comptées (même une partie des articles), « Valider » : le stock est corrigé par des écritures d'ajustement (justification obligatoire au-delà de 2 000 F d'écart). Les sorties de stock (casse, repas du personnel, cadeau…) se font avec « Perte ».
- **Sauvegardes en ligne chiffrées** : à la liaison au serveur, une **clé de récupération** (30 caractères) est affichée : **notez-la hors du PC**. Sans elle, une restauration sur un nouveau PC est impossible (l'assistant la demande). Le serveur ne peut pas lire les copies. Ligne de commande : `--restore-cloud <url> --code <code> --key <clé>`.
- **Ticket thermique** : Caisse → Imprimante → « Modèle de ticket » : classique, avec logo (logo Dr. Food tramé en points, nom et TOTAL en grand) ou compact. À essayer avec « Ticket d'essai » sur la vraie imprimante (non vérifié sans matériel : si le logo ne s'imprime pas, revenez à « Classique »).
- **Écran cuisine** : bandeau (en cours, attente moyenne, retards), son à chaque nouvelle commande (coupable), barre de temps par commande, retour à l'étape précédente en cas d'erreur de touche.

## Rupture signalée par la cuisine

Sur l'écran Cuisine, **Signaler une rupture** : choisir un ingrédient (tous les produits qui l'utilisent sont bloqués) ou un produit. À la caisse, le produit devient grisé, non sélectionnable, marqué « Rupture », un bandeau rouge et un bip préviennent en moins de 4 secondes, et une vente forcée est refusée (ITEM_OUT). La cuisine clique **Disponible de nouveau** pour réactiver.

## Temps réel

Le serveur de la caisse pousse un signal (flux SSE `/api/events`) à chaque changement : cuisine, caisse, suivi des commandes et notification « prête » se mettent à jour aussitôt, sans attendre le rafraîchissement périodique (gardé en secours si la connexion se coupe).

## Boîte de notifications du gérant

Une cloche dans l'en-tête (PWA et poste en mode complet) liste en temps réel : ruptures de produit ou d'ingrédient (et leur réactivation), ouverture de caisse, fermeture à valider, fermeture validée ou refusée. Le compteur rouge indique les non-lues (mémorisées par appareil) ; un bip signale les alertes. Sur le site distant, la liste est publiée avec les instantanés de la caisse.

## Première installation du poste caisse : connexion obligatoire

Au premier lancement, la caisse (programme Windows) demande d'abord l'adresse du serveur et un code d'appairage (Gestion › Appareils › « Nouveau code d'appairage »). Sans connexion, on ne peut ni créer le restaurant ni lancer la démonstration. Une fois connecté : si le serveur a déjà une sauvegarde, on peut la restaurer ; sinon l'installation reprend l'établissement et la configuration publiés par la caisse existante (ticket, TVA, fuseau, modèle de ticket…), l'imprimante restant propre à ce PC, et le poste est relié au serveur dès la fin. Pour des essais hors connexion : `FF_OFFLINE_SETUP=1` (ou `--demo`).

## Comptes et configuration créés par le gérant (annuaire central)

Le gérant (ou l'administrateur) se connecte à la PWA en ligne (2FA) et, dans **Équipe**, crée les comptes du personnel (nom, rôle, accès, PIN) ; dans **Réglages**, il règle l'établissement, la TVA, le ticket (modèle, logo)… Tout est enregistré sur le serveur Laravel (tables `staff` et `server_settings`, routes `/admin/staff` et `/admin/config`). Le poste caisse les récupère :
- à l'installation (après la connexion au serveur) : plus de compte gérant à créer sur le PC si le serveur en a déjà un ;
- ensuite à chaque synchronisation (environ une minute), **dans les deux sens** : les comptes créés ou modifiés en ligne descendent sur le poste ; ceux créés ou modifiés sur le poste (Équipe, Réglages) montent au serveur et apparaissent dans la PWA. En cas de conflit, la modification la plus récente gagne. Rien n'est supprimé : un compte se désactive.
- les réglages communs suivent la même règle (date de dernière modification) ; le nom de l'imprimante, la table de caractères et le tiroir restent propres à chaque PC.
Les PIN créés en ligne sont hachés (PBKDF2) sur le serveur ; le poste les vérifie sans jamais connaître le code.

## Cuisine : sorties d'ingrédients et produits périmés

- **DLC à la réception** : dans Gestion › Stock › Réception et dans « Nouvel achat », un champ « Date limite (DLC) » (facultatif). Une DLC déjà dépassée est refusée : on ne réceptionne pas de périmé.
- **Écran cuisine › Ingrédients** : liste des ingrédients avec le stock utilisable, la prochaine DLC et l'état (OK / à utiliser en priorité / **PÉRIMÉ**). Le bouton **Sortir** retire une quantité du stock et dit de quel lot la prendre (DLC la plus proche d'abord). Il ne prend **jamais** dans un lot périmé : si la quantité demandée obligerait à en utiliser, la sortie est refusée.
- **Périmé détecté** : bandeau rouge « PÉRIMÉ : NE PAS UTILISER » sur l'écran cuisine avec un son, bouton **Jeter le périmé** (perte « périmé » tracée par lot). Le gérant reçoit une notification (périmé, ou DLC dans 2 jours ou moins).
- **Caisse** : un ingrédient périmé ne compte plus dans le stock. Un produit qui obligerait à l'utiliser est grisé et la vente est refusée (« Ingrédient périmé, à jeter ») tant que le périmé n'est pas jeté ou qu'il n'y a pas de bon stock.

## Dépenses (sorties d'espèces) et comptage de la caisse

- **Entrée d'espèces** : aucune validation, l'argent est encaissé.
- **Sortie d'espèces** : s'enregistre tout de suite, sans PIN, et ne bloque jamais le caissier. Le gérant reçoit aussitôt une notification (cloche) puis décide dans **Gestion › Clôtures › Sorties d'espèces à valider** : **Valider** ou **Rejeter** (motif obligatoire). Une dépense rejetée reste comptée dans le tiroir (l'argent est bien sorti) mais elle est signalée « Rejetée » dans les sessions et le suivi. Une sortie saisie par le gérant lui-même est déjà validée.
- **À distance** (PWA en ligne, hors du restaurant) : le gérant voit la liste et décide ; la décision part sur le serveur et la caisse l'applique en quelques secondes (table `device_commands`, route `POST /admin/commands`, la caisse lit `GET /sync/commands`).
- **Ouverture et fermeture de caisse** : plus besoin de compter les billets. On saisit directement le montant, ou on clique sur **Exact** (fond habituel à l'ouverture, espèces attendues à la fermeture). Le bouton « Compter les billets » reste disponible pour le détail.

## Ajout intelligent dans l'éditeur d'articles (Gestion › Menu › Nouvel article)

L'éditeur devine ce qu'est l'article d'après son nom, sa catégorie et sa famille (boisson, plat, accompagnement) et propose des **ajouts rapides** d'un clic :
- **Boisson** : suggestion de passer en « Produit revendu » ; tailles 33 cl / 50 cl / 1 L / 1,5 L ; options Glaçons et Sucre.
- **Plat** : retraits (sans oignon, sans sauce…), cuisson, sauces ; suppléments Sauce piquante +100, fromage +300, viande (steak) +1 500, œuf +200, bacon, oignons caramélisés, frites.
- Les suppléments choisis sont créés comme articles « Supplément » au moment d'enregistrer l'article (rien n'est créé si vous annulez) ; le prix reste modifiable avant.

## Stock : ajout, modification, suppression (Gestion › Stock)
- « + Nouvel article de stock » : nom, type, unité (g/ml/pc), seuil minimum, unité d'achat (ex. Carton ×24), blocage de vente en rupture.
- « Modifier » / « Supprimer » sur chaque ligne (poste caisse uniquement ; en PWA distante, lecture seule).
- Supprimer = retirer des listes : refusé si le stock n'est pas à zéro ou si l'article est dans une recette ; l'historique est conservé.
- L'unité ne peut plus changer dès qu'il y a des mouvements.

## Divers
- Gestion : l'onglet « Tickets » s'appelle « Ventes » (la caisse garde « Tickets »).
- L'option « Sans… réduit le stock » est supprimée : un retrait n'a jamais d'effet sur le stock.
- Curseur « main » sur tout ce qui se clique, cases à cocher aux couleurs de la marque.

## Écran de verrouillage
- Si la session expire (ou en cliquant « Verrouiller »), un écran « Caisse verrouillée » s'affiche : on tape son PIN et on reprend, la commande en cours reste intacte. « Ce n'est pas moi » permet de changer d'opérateur.
- Test : connectez-vous, ajoutez un article, puis redémarrez le serveur ou attendez : l'écran se verrouille en moins de 10 s.

## Tester le serveur en ligne depuis un téléphone (réseau local)
- `127.0.0.1` ne marche que sur le PC. Lancez Laravel avec `php artisan serve --host=0.0.0.0 --port=8088`, autorisez les ports 8088 et 4781 dans le pare-feu Windows, puis utilisez `http://<IP du PC>:8088` (ex. 192.168.1.2) depuis le téléphone.
- Si le serveur est éteint, Réglages affiche « Le serveur en ligne ne répond pas (adresse) » au lieu de « fetch failed ». Les opérations en attente repartent seules (chaque minute) dès qu'il répond.
- Test rapide sur le PC : ouvrir `http://127.0.0.1:8088/health`.
- Après chaque `git pull` : `php artisan migrate` dans `apps/server-laravel` (répondre `yes`). Sans cela, le suivi à distance échoue en erreur 500.
- Sur téléphone : tirer vers le bas depuis le haut d'un écran recharge l'application.

## Notifications de connexion / déconnexion
- Quand un caissier, un cuisinier ou un comptable se connecte ou se déconnecte, le gérant reçoit une notification (pas pour les connexions d'un gérant ou d'un admin). Une connexion répétée de la même personne dans les 10 minutes (déverrouillage) n'en recrée pas.
- « Commande(s) en attente » n'est plus dans la barre du haut : le bouton est à côté du titre « Menu » sur l'écran de prise de commande.

## Logo, fermeture du logiciel, tiroir
- Réglages › Établissement : « Changer le logo » (PNG/JPG/WebP), « Revenir au logo par défaut ». Il s'affiche partout sauf sur le ticket imprimé (inchangé) et se synchronise avec les autres postes et téléphones.
- Poste Windows : fermer la fenêtre (croix, Alt+F4) avec une caisse ouverte affiche « La caisse n'est pas fermée » (Retourner / Quitter quand même). Deux demandes de fermeture rapprochées (moins de 3 s) ferment quand même. À tester sur le PC : reconstruire le programme (`pnpm --filter desktop build`).
- L'écran de verrouillage rappelle de refermer le tiroir-caisse (un tiroir ne se ferme pas par logiciel).

## Vente par un gérant sur la caisse d'un caissier
- Les tickets, le détail des ventes et le Z indiquent le vendeur réel (migration 21). Le Z imprime « Ventes par vendeur » dès qu'il y a plusieurs vendeurs.
- L'écran de prise de commande affiche un bandeau ambre quand on vend sur la caisse ouverte par un autre, et le gérant reçoit une notification (une fois par session et par vendeur).

## Installer la PWA sur iPhone
- Ouvrez le lien de la gestion (avec le QR code ou `http://IP-du-PC:4781/?t=…`) dans Safari, connectez-vous, puis Partager › Sur l'écran d'accueil. Faites-le **depuis la page ouverte avec le lien complet** : l'icône garde alors le jeton et s'ouvre sans « Connexion à la caisse perdue ».
- Si une ancienne icône affiche ce message : supprimez-la, rouvrez le lien complet et recréez l'icône.
- Téléphone qui affiche « Connexion à la caisse perdue » : sur le PC, ouvrez la fenêtre d'adresse réseau (tablette/téléphone) › « Générer un code » ; sur le téléphone, « Saisir le code de connexion » et tapez les 6 chiffres (10 minutes, usage unique). Le téléphone retient l'accès dans l'icône.
- Sur téléphone, l'adresse garde `?t=…` : créez l'icône depuis la page ouverte avec le lien complet.
