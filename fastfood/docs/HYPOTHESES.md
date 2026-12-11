# Phase 0 — Hypothèses et questions ouvertes

## Hypothèses retenues — **validées par le client** (à corriger si les faits changent)
| # | Hypothèse | Impact si fausse |
|---|---|---|
| H1 | Un seul restaurant, Sénégal, fuseau `Africa/Dakar`, devise XOF | Fiscalité, tickets |
| H2 | Caisse sur Windows 10/11 64 bits ; tablettes Android pour la cuisine | Choix matériel/PWA |
| H3 | Paiements : espèces + mobile money **manuel** (Wave, Orange Money) au MVP ; pas d'API opérateur | Spec 12 |
| H4 | TVA : mode **optionnel** avec taux par défaut 18 %, modifiable par l'Admin | Spec 14 |
| H5 | Imprimante thermique ESC/POS (58 ou 80 mm) via le spooler Windows, tiroir branché sur l'imprimante (RJ11) | Driver tiroir/impression |
| H6 | 1 poste caisse + 1 à 2 écrans cuisine au démarrage ; la caisse sert de hub local | Architecture réseau local |
| H7 | Livraison par ses propres livreurs : **non** au MVP (module désactivé) | Spec 02 |
| H8 | Horaires : 11:00–23:00, coupure de journée commerciale à 05:00 | Spec 13 |
| H9 | Hébergement **Infomaniak** (PHP 8.3, SSH, Composer 2, cron, MySQL) pour environ CHF 10,91/mois ; serveur **Laravel** | Spec 15 |

## Questions bloquantes (à trancher avant la fin du MVP)
1. **Statut fiscal** : le restaurant est-il assujetti à la TVA, et quelles obligations DGID (facturation normalisée) s'appliquent-elles ? → détermine le mode TVA et le module fiscal.
2. **Numéros marchands Wave / Orange Money** utilisés, et besoin d'intégrer leurs API plus tard ?
3. **Modèle exact d'imprimante thermique et de tiroir** (marque, interface USB/réseau) pour valider le driver.
4. **Nombre de postes de caisse** et d'écrans cuisine.
5. **Horaires d'ouverture réels** et livraison par vos propres livreurs (oui/non).

Tant que ces points ne sont pas tranchés, le code reste **paramétrable** (jamais de règle fiscale ou d'horaire codée en dur).
