# Phase 0 — Backlog priorisé

Légende : **P1** MVP · **P2** gestion fine · **P3** intelligence. Statut : ✅ fait · 🔜 prochain · ⬜ à faire.

## P1 — MVP vendable
| ID | Élément | Critère d'acceptation | Statut |
|---|---|---|---|
| P1-01 | Noyau argent FCFA (entiers, arrondis, répartition) | Aucun flottant ; somme des parts exacte ; tests | ✅ |
| P1-02 | TVA configurable (désactivée/optionnelle/obligatoire) | Règles et cas de test de la spec 14 | ✅ (calculs) · ⬜ (config persistée) |
| P1-03 | Pack Hamburger+Coca (parts figées) | 1 478 + 522 = 2 000 ; économie 300 | ✅ (calcul) |
| P1-04 | Journée commerciale / fuseau | Service après minuit rattaché au bon jour | ✅ (calcul) |
| P1-05 | Espèces : arrondi, rendu, comptage par coupures | Tests ; écart d'arrondi tracé | ✅ (calculs) |
| P1-06 | Schéma SQLite + migrations + interface `SqlDriver` | Migrations rejouables et vérifiées par empreinte ; montants entiers ; triggers d'intégrité ; audit chaîné ; 17 tests | ✅ |
| P1-07 | Machine à états **session de caisse** | Aucune vente sans session (noyau **et** base) ; clôture refusée si tickets en attente ; Z juste au franc près ; mouvements et No sale avec motif + manager | ✅ |
| P1-08 | Numérotation des tickets + rapprochement mobile money | Numéros continus sans trou par poste, jamais en double entre postes ; chaîne de hachage vérifiable ; références Wave/Orange uniques et normalisées ; relevés importés (CSV) et rapprochés ; seuil de validation manager | ✅ (90 tests) |
| P1-09 | Outbox + idempotence + HLC (`packages/sync`) | 100 ventes sur 2 postes hors ligne → aucun doublon, aucune perte, totaux identiques ; lots ≤ 500 ; backoff ; réponse perdue ; file morte ; dérive d'horloge ; reprise de curseur | ✅ (moteur + serveur simulé ; transport HTTP/PHP à faire en P1-15) |
| P1-10 | Squelette caisse Tauri + écran de vente tactile | Vente complète en mode avion | ⬜ |
| P1-11 | Couche matériel : ticket thermique + tiroir | Tiroir ouvert < 500 ms ; échec n'empêche pas la vente | ⬜ |
| P1-12 | Menu de base (catégories, variantes, modificateurs, suppléments, menus) | Spec 05a : validation, héritage TVA/poste, prix par ligne avec TVA, menu réparti (1 478 + 522), disponibilité, journal des modifications, historique des prix, rupture manuelle | ✅ (domaine + persistance + sync ; **écrans à faire**) |
| P1-13 | Stock de base (recettes, événements, réception, inventaire) | Spec 06a : unités entières, recettes avec rendement et sous-recettes, stock par événements, CMP, vente = sortie de stock dans la même transaction, annulation (retour ou perte), inventaire validé par manager, fusion exacte de 2 postes hors ligne | ✅ (domaine + persistance + sync ; **écrans à faire**) |
| P1-14 | Hub local + KDS PWA | Aucun ticket perdu/dupliqué ; indicateur d'état | ⬜ |
| P1-15 | Serveur Laravel (auth, appairage, sync) | Contrat d'API figé et vérifié avec le moteur TypeScript ; Argon2id + 2FA + Sanctum + renouvellement rotatif ; envois sérialisés ; 41 tests Laravel + contrat sur SQLite **et** MariaDB | ✅ (**essai réel sur Infomaniak non fait**) |
| P1-16 | PWA manager : login rôles + 2FA, menu, prix, rapports simples | Spec 11 | ⬜ |
| P1-17 | Commande téléphonique (recherche par numéro) | < 30 s pour un client connu | ⬜ |

## P2 — Gestion fine
Packs (création manuelle, spec 05b) · péremptions et FEFO (09) · analyses de ventes et d'ingrédients (07) · achats et fournisseurs (06b) · rapprochement mobile money.

## P3 — Intelligence
Alertes intelligentes avec **phase d'observation 2–4 semaines** (08) · propositions de packs · suggestions à la caisse · (optionnel) commande autonome (04).

## Validation sur le poste de l'exploitant
- **Windows + Laragon, PHP 8.5.4, Node 22** : l'exploitant déclare que **tous les tests passent** (`pnpm test`, `pnpm test:php`, et selon ses essais `pnpm test:mysql`). Ce résultat est déclaré, pas mesuré ici ; aucune capture n'a été conservée.
- **Pas encore validés** : matériel (imprimante thermique, tiroir), essai réel chez Infomaniak, MySQL 8 de l'hébergeur, interface.

## Prochaines étapes proposées
1. ✅ Hypothèses validées ; P1-06/07 livrés (51 tests).
2. ✅ P1-06 à P1-09, P1-12, P1-13, P1-15 livrés (156 tests TypeScript + 32 PHP). Prochain : essai réel du serveur sur Infomaniak (SSH, Composer, cron), puis P1-10/11 (interface caisse Tauri + matériel), P1-14 (hub local + KDS), P1-16 (PWA manager), P1-17 (écran commande téléphonique).
3. Prototype matériel (imprimante + tiroir) sur le **vrai modèle** dès qu'il est connu.
4. Questions encore ouvertes : statut fiscal/TVA, numéros marchands, modèle d'imprimante, nombre de postes, horaires.
