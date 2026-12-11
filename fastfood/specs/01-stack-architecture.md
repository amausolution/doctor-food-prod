# Spec — Stack et architecture

> Fichier de spécification détaillée. À lire avant de travailler sur ce module. Le cadrage global est dans `../PROMPT.md`.

## Stack imposée (modifiable si tu justifies)
- **Langage** : TypeScript strict partout.
- **UI** : React + Vite, Tailwind, composants accessibles. Mode tactile prioritaire (boutons ≥ 48 px), mode clair/sombre.
- **Desktop : Windows 10/11 (64 bits) uniquement pour l'instant** (macOS/Linux plus tard, sans les bloquer : code portable, pas d'API Windows en dehors d'une couche matériel isolée). **Tauri 2** (WebView2, Rust pour la couche matériel) ; Electron seulement si une contrainte technique le justifie, à documenter. Installeur **MSI/NSIS**, installation sans droits admin si possible, démarrage automatique avec Windows, mode kiosque/plein écran optionnel, **auto-update** signé, **signature de code** de l'exécutable.
  - **Impression ticket** : ESC/POS par **spooler Windows en mode RAW** (winspool, imprimante installée avec son pilote), ou USB direct (libusb/WinUSB), réseau TCP (port 9100), série/COM, Bluetooth ; découverte et test depuis les paramètres.
  - **Tiroir-caisse** : impulsion via l'imprimante (RJ11, `ESC p`) en priorité ; port COM ou USB en repli.
  - **Afficheur client** : second écran ou afficheur COM/USB (protocoles courants).
  - **Mobile money** : derrière l'abstraction `MobileMoneyProvider` (voir section dédiée) ; pas de TPE carte pour l'instant, mais l'abstraction `PaymentTerminal` reste prévue.
  - **Hub local** : serveur WebSocket embarqué ; règle du **pare-feu Windows** créée à l'installation (réseau privé uniquement) ; IP fixe ou nom d'hôte conseillé.
  - **Électricité et réseau instables** : prévoir coupures de courant fréquentes (onduleur recommandé pour PC, imprimante et routeur) et Internet intermittent ou à bas débit (4G) ; tout doit continuer à fonctionner en local, synchronisation légère et reprenable.
  - **Robustesse Windows** : base SQLite hors dossier d'installation (`%APPDATA%`), sauvegarde automatique quotidienne locale, reprise après coupure de courant ou extinction brutale (WAL, transactions), mises à jour Windows sans perte de session de caisse (reprise de session).
- **Web/PWA (sans caisse)** : réservée à l'**administration/manager** et à l'**écran cuisine (KDS)**. Aucune vente, aucun encaissement, aucune session de caisse ni tiroir dans la PWA. Service Worker (Workbox), manifest, installable, mises à jour en arrière-plan, hors ligne pour la cuisine.
- **Données locales** : **SQLite sur le desktop** (caisse, source de vérité locale) ; **IndexedDB sur la PWA** (suffisant pour l'écran cuisine et le cache manager) via une couche d'abstraction unique ; SQLite WASM + OPFS seulement si un besoin de performance le justifie. **La logique métier ne connaît pas le stockage**.
- **Sync** : modèle **local-first** avec journal d'opérations (event log / outbox), identifiants UUID v7 générés côté client, horloges hybrides (HLC), résolution de conflits déterministe (LWW par champ ou CRDT pour les quantités/stock).
- **Backend : serveur Laravel 13 sur Infomaniak** (PHP ≥ 8.3, MySQL/MariaDB ; SQLite pour les essais), API REST JSON en HTTPS, jetons Sanctum + renouvellement rotatif, 2FA TOTP, rôles, **mono-restaurant**. Voir `15-hebergement-serveur.md`.
- **Monorepo** : pnpm workspaces — `packages/core` (domaine), `packages/db`, `packages/sync`, `packages/ui`, `apps/desktop`, `apps/web`, `apps/server-laravel` (API Laravel : synchronisation, comptes de la PWA).
- **Tests** : Vitest (unitaires), Playwright (E2E, dont scénarios hors ligne), tests de sync avec réseau coupé/instable.
