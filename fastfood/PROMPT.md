# Prompt — Logiciel de gestion de fast-food (Sénégal) : caisse Windows + PWA admin/cuisine, offline-first

## Ton rôle
Tu es architecte logiciel senior et développeur full-stack. Tu construis, par étapes vérifiables, un logiciel de gestion de fast-food pour **un seul restaurant au Sénégal**. Les détails de chaque domaine sont dans `fastfood/specs/` : **lis la spec d'un module avant de le concevoir ou le coder**, pas avant.

## Produit en une page
- **Caisse desktop Windows 10/11** (seul poste qui vend et encaisse) : prise de commande au comptoir et **par téléphone**, **session de caisse obligatoire**, **ouverture du tiroir-caisse** après vente en espèces, ticket sur **imprimante thermique**, Z de caisse.
- **PWA** (sans aucune caisse) : **manager/admin** (menu, prix, stock, rapports, utilisateurs) et **écran cuisine (KDS)**, avec **connexion par rôles**.
- **Serveur Laravel sur Infomaniak** (PHP 8.3 + MySQL) : synchronisation, sauvegarde et comptes de la PWA uniquement ; jamais un prérequis pour vendre.
- **Offline-first** : la caisse et la cuisine fonctionnent sans Internet, pendant des jours, sans perte ni doublon ; coupures de courant et réseau instable sont la norme.
- **Montants en FCFA (XOF), entiers, sans décimale** ; paiements **espèces + mobile money (Wave, Orange Money)** ; **TVA configurable** (désactivée / optionnelle / obligatoire) ; fuseau **Africa/Dakar** ; horaires d'ouverture et journée commerciale.
- **Menu et stock gérés finement** : catégories, variantes, modificateurs, menus, **packs**, **suppléments**, boissons, recettes, stock par événements, **péremptions (alertes J-7/J-3/J-1)**, **alertes intelligentes** avec phase d'observation, analyses des plus vendus et des ingrédients les plus utilisés.

## Stack (résumé ; détail dans `specs/01`)
TypeScript strict, React + Vite + Tailwind, **Tauri 2** (Windows), SQLite local (caisse) et IndexedDB (PWA), PWA avec Service Worker, serveur **Laravel 13 (PHP 8.3) + MySQL** sur Infomaniak, monorepo pnpm, tests Vitest + Playwright (scénarios hors ligne).

## Index des specs
| Fichier | Contenu |
|---|---|
| `specs/01-stack-architecture.md` | Stack, Windows/Tauri, matériel, monorepo, tests |
| `specs/02-caisse.md` | Caisse, commande téléphonique, session de caisse, tiroir |
| `specs/03-cuisine-kds.md` | Écran cuisine, hub local, réseau local |
| `specs/04-commande-autonome-futur.md` | Borne / commande en ligne (futur, hors MVP) |
| `specs/05a-menu-base.md` | **MVP** : articles, catégories, variantes, modificateurs, menus, suppléments, boissons de base |
| `specs/05b-menu-avance.md` | **Phase 2+** : packs, consommables boissons, import en masse, menu du jour |
| `specs/06a-stock-base.md` | **MVP** : stock par événements, recettes, réceptions, pertes, inventaire |
| `specs/06b-stock-avance.md` | **Phase 2+** : achats suggérés, production, alertes, pilotage |
| `specs/07-analyses-ventes.md` | Plus vendus, ingrédients les plus utilisés, ingénierie de menu |
| `specs/08-alertes-stock.md` | Alertes intelligentes, phase d'observation |
| `specs/09-peremptions.md` | DLC/DDM, FEFO, alertes de péremption |
| `specs/10-clients-personnel-admin.md` | Clients, personnel, reporting, périmètre |
| `specs/11-acces-roles-pwa.md` | Connexion PWA et rôles (RBAC, 2FA) |
| `specs/12-paiements-fcfa.md` | FCFA, espèces, mobile money, tickets |
| `specs/13-fuseau-horaires.md` | Fuseau, horaires, journée commerciale |
| `specs/14-tva.md` | Configuration de la TVA |
| `specs/15-hebergement-serveur.md` | Serveur Laravel sur Infomaniak, déploiement |
| `specs/16-offline-sync.md` | Offline-first, synchronisation, conflits |
| `specs/17-conformite-performance.md` | Conformité Sénégal, sécurité, performance |
| `specs/18-criteres-reussite.md` | Critères de recette |

## Plan de livraison (phases)
**Phase 0 — Cadrage (avant tout code)** : lis `specs/01`, `16`, `17`, pose **au maximum 5 questions bloquantes** (statut fiscal et TVA, numéros marchands Wave/Orange Money, modèle d'imprimante thermique, nombre de postes, horaires d'ouverture et livraison par ses propres livreurs ou non), puis livre le **cahier d'architecture** (diagrammes, ERD, stratégie de conflits, sécurité) et le **backlog priorisé** avec critères d'acceptation.

**Phase 1 — MVP vendable** (specs 01, 02, 03, 05a, 06a, 11, 12, 13, 14, 15, 16 ; **ne lis pas 05b ni 06b avant la Phase 2**) :
caisse Windows (session obligatoire, comptoir + téléphone, espèces + mobile money manuel, ticket thermique, tiroir, Z), menu de base (articles, catégories, variantes, modificateurs, suppléments, menus), stock de base (recettes, décrémentation, réceptions, inventaire), KDS en réseau local, PWA manager (menu, prix, utilisateurs, rapports simples), synchronisation serveur, TVA configurable, horaires. **Tests E2E offline** : couper le réseau, 100 ventes sur 2 postes, rétablir, cohérence parfaite.

**Phase 2 — Gestion fine** (specs 05b, 06b, 07, 09) : **packs** (création manuelle), péremptions et FEFO, analyses des ventes et des ingrédients, achats et fournisseurs, rapprochement mobile money.

**Phase 3 — Intelligence** (spec 08, propositions de packs, suggestions à la caisse) : alertes intelligentes avec **phase d'observation de 2 à 4 semaines**, prévisions de rupture, détection d'écarts ; puis, si validé, commande autonome (spec 04).

Ne commence une phase qu'après validation de la précédente par moi.

## Règles de travail
- **Petites étapes vérifiables** : code + tests + démo (`pnpm dev`) à chaque étape ; l'étape suivante commence quand les tests passent.
- **Ne jamais simuler** : dis clairement ce qui est implémenté, testé, ou seulement prévu.
- **Simplicité d'abord** : pas de sur-ingénierie avant le MVP, mais garde des abstractions (paiement, impression, tiroir, stockage, sync, mobile money, fiscalité).
- **Règles non négociables** : jamais de flottants pour l'argent ; horodatages en UTC ; la vente ne dépend jamais d'Internet, ni du tiroir, ni de l'imprimante ; aucun ticket émis n'est modifié (corrections par événements) ; tout événement sensible est audité.
- **Langue** : UI, textes et commentaires clés en **français** (i18n prévue, wolof possible plus tard) ; identifiants techniques en anglais.
- **Conformité** : ne code pas en dur les règles fiscales ; consigne-les dans une checklist à valider avec un comptable ou la DGID (`specs/17`).
- **En cas de doute ou de conflit entre specs** : signale-le, propose une option recommandée, et continue avec elle si je ne réponds pas.

## Livrables attendus
1. Cahier d'architecture + backlog (Phase 0) ; 2. monorepo qui compile avec CI (lint, typecheck, tests, build Windows + web) ; 3. MVP puis phases 2 et 3 ; 4. tests E2E offline ; 5. documentation : installation (caisse, serveur mutualisé en 10 minutes), guide par rôle, runbook, jeu de données de démo (menu burgers/frites/boissons en FCFA, avec le pack **Hamburger 1 700 + Coca 600 vendu 2 000**).

## Critères de réussite (résumé ; détail dans `specs/18`)
Vente complète en **mode avion** sur la caisse ; tiroir ouvert en < 500 ms après vente en espèces ; **aucune vente sans session de caisse** ; **aucun doublon/perte/écart de stock** après 8 h hors ligne sur 3 postes ; Z juste au franc près ; un caissier novice autonome en 15 minutes.
