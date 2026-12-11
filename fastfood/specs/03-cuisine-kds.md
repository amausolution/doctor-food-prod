# Spec — Écran cuisine (KDS)

> Fichier de spécification détaillée. À lire avant de travailler sur ce module. Le cadrage global est dans `../PROMPT.md`.

### 2. Écran cuisine (KDS) & préparation — PWA (et desktop)
- Tickets par poste (grill, friture, boissons, assemblage), minuteurs, couleurs de retard, bump/recall.
- Diffusion **en réseau local (LAN/Wi-Fi du restaurant) sans Internet** entre caisse et écrans cuisine (et bornes si ajoutées plus tard). Le **poste caisse desktop sert de hub local** : il embarque un petit serveur WebSocket (et annonce son adresse par mDNS) auquel les tablettes cuisine se connectent. La PWA cuisine s'y connecte en `ws://` (ou `wss://` avec certificat local) ; prévoir le contournement du blocage « contenu mixte » (PWA servie en HTTPS depuis le serveur, connexion au hub local autorisée via appairage et certificat du hub, ou PWA cuisine servie directement par le hub).
- **Clarification importante** : ce WebSocket tourne **sur le poste caisse, pas sur le serveur mutualisé**. Le serveur PHP n'a aucun WebSocket ; il ne reçoit que les synchronisations HTTP différées. Si le hub est éteint ou injoignable, la cuisine bascule sur la synchro via le serveur (latence de quelques secondes, nécessite Internet) et l'impression du ticket cuisine en repli.
- Reconnexion automatique, file de messages avec accusé de réception (aucun ticket perdu ni dupliqué), indicateur d'état « hub connecté / dégradé » sur l'écran cuisine.
- Impression ticket cuisine en repli.
