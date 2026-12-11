# Phase 0 — Cahier d'architecture (v0.1)

## 1. Vue d'ensemble
```
 ┌──────────────── Restaurant (réseau local, sans Internet) ────────────────┐
 │  Caisse Windows (Tauri)                   Tablettes cuisine (PWA KDS)    │
 │  ┌──────────────────────────┐   ws://     ┌──────────────────────────┐   │
 │  │ UI React                 │◄───────────►│ UI React (PWA)           │   │
 │  │ @fastfood/core (domaine) │   hub local │ IndexedDB (cache)        │   │
 │  │ SQLite (source locale)   │             └──────────────────────────┘   │
 │  │ Outbox + moteur d'alertes│                                            │
 │  │ Matériel : imprimante,   │                                            │
 │  │ tiroir, afficheur        │                                            │
 │  └────────────┬─────────────┘                                            │
 └───────────────┼──────────────────────────────────────────────────────────┘
                 │ HTTPS court (push outbox / pull curseur), quand Internet
        ┌────────▼─────────┐        ┌───────────────────────────┐
        │ Serveur Laravel  │◄──────►│ PWA manager/admin (en ligne)│
        │ + MySQL (Infom.) │        └───────────────────────────┘
        └──────────────────┘
```
Principe : **la caisse est la source de vérité locale** ; le serveur synchronise et sauvegarde ; le temps réel entre postes passe par le **hub local sur la caisse**, jamais par le serveur.

## 2. Découpage du dépôt
| Chemin | Rôle | État |
|---|---|---|
| `packages/core` | Domaine pur TypeScript (argent, TVA, packs, caisse, journée commerciale) — sans I/O | **Fait (v0)**, 19 tests |
| `packages/db` | Schéma SQL, migrations, accès SQLite/IndexedDB derrière une interface `Store` | À faire |
| `packages/sync` | Outbox, curseurs, HLC, idempotence, résolution de conflits | À faire |
| `packages/ui` | Composants tactiles partagés | À faire |
| `apps/desktop` | Caisse Tauri (Windows), couche matériel Rust isolée | À faire |
| `apps/web` | PWA manager et KDS | À faire |
| `apps/server-laravel` | API Laravel (synchronisation, comptes PWA), Infomaniak | **Fait (v0.2)** : 41 tests Laravel + contrat TypeScript, SQLite et MariaDB |

Règle : `core` n'importe rien d'extérieur ; `db`/`sync` dépendent de `core` ; les apps dépendent des packages ; la logique métier ne connaît pas le stockage.

## 3. Modèle de données (extrait, MVP)
Tous les identifiants : **UUID v7** générés côté client. Tous les montants : **entiers FCFA**. Horodatages : **UTC ISO 8601**.
- `establishment`, `device` (poste, type, clé d'appairage), `user` (rôle, PIN haché), `audit_log` (chaîné par hachage).
- `category`, `item` (type : prepared/resold/menu/pack/supplement/service), `variant`, `modifier_group`, `modifier`, `menu_slot`, `price_history`.
- `stock_item`, `unit_conversion`, `recipe`, `recipe_line`, `stock_event` (**append-only**), `supplier`, `receipt`.
- `cash_session` (opérateur, tiroir, fond), `cash_movement`, `drawer_event`, `z_report`.
- `order` (canal, statut, client), `order_line` (prix, TVA, parts figées), `payment` (espèces/mobile money, référence unique), `customer`.
- `outbox` (opération, clé d'idempotence, tentatives), `sync_cursor`, `config` (TVA, horaires, versions).

## 4. Synchronisation et conflits
| Entité | Stratégie |
|---|---|
| Commandes, paiements, événements de stock, audit | **Append-only**, clé d'idempotence unique ; jamais de mise à jour destructive |
| Stock | **Somme d'événements** (identique partout après fusion) |
| Catalogue, prix, configuration | **LWW par champ** (HLC), serveur prioritaire à égalité, journal avant/après |
| Numérotation des tickets | Préfixe poste + séquence locale ; séquence fiscale gérée par la caisse |
| Statut d'observation des alertes | Valeur du serveur prioritaire |
Transport : lots ≤ 500 opérations, retry exponentiel, reprise après coupure, détection de dérive d'horloge.

## 5. Sécurité
- PWA : login + rôles (Admin, Manager, Cuisine, Comptable), **2FA TOTP** pour Admin/Manager, jeton Sanctum 15 min + renouvellement rotatif, rate limiting, audit.
- Caisse : PIN par opérateur, **sessions de caisse obligatoires**, base locale chiffrée, appairage des postes révocable.
- Serveur : PDO préparé, Argon2id, CORS restreint, `.env` hors du dossier public, journaux hors public.
- Aucun secret dans le code ; checklist de conformité fiscale validée avec un comptable/DGID.

## 6. Matériel (Windows)
Interfaces isolées côté Rust : `Printer` (spooler RAW / TCP 9100 / USB), `CashDrawer` (impulsion `ESC p` via imprimante), `CustomerDisplay`. **Un échec matériel ne bloque jamais une vente** (file de réessai, bouton « Rouvrir le tiroir », trace d'audit).

## 7. Décisions et risques
| Sujet | Décision | Risque / mitigation |
|---|---|---|
| Desktop | Tauri 2 | Rust nécessaire pour le matériel → couche petite et testée sur le vrai matériel tôt |
| PWA ↔ hub local | Servir la PWA cuisine **depuis le hub** (évite le contenu mixte) | Certificat local si besoin de `wss://` ; à prototyper en priorité |
| Stock négatif | Autorisé avec avertissement | Écarts corrigés à l'inventaire |
| Alertes | Règles + statistiques locales, phase d'observation | Faux positifs → seuils manuels au départ |
| Hébergement | Laravel sur Infomaniak, pas de WebSocket serveur | Latence cuisine si le hub tombe → repli sync serveur |
| Concurrence MySQL | Envois sérialisés par un verrou | Un poste qui lit entre deux validations pourrait sauter des opérations sans ce verrou |
