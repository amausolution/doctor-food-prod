# Spec — Configuration de la TVA

> Fichier de spécification détaillée. À lire avant de travailler sur ce module. Le cadrage global est dans `../PROMPT.md`.

## Configuration de la TVA (activable, désactivable, obligatoire ou non)
La TVA est un **paramètre de l'établissement**, modifiable depuis la PWA manager/admin (jamais en dur) :
- **Mode 1 — Désactivée** : le restaurant n'est pas assujetti ; aucune TVA calculée ni affichée ; prix = prix de vente ; le ticket ne montre pas de ligne TVA.
- **Mode 2 — Activée, optionnelle** : la TVA s'applique selon la configuration de chaque produit/catégorie (taux par défaut, produit exonéré, taux réduit/zéro) ; le caissier ne peut pas la modifier à la vente.
- **Mode 3 — Activée et obligatoire** : **tous** les produits et tickets sont soumis à la TVA ; impossible d'exonérer une ligne ou un ticket sans droit **Admin** ; chaque dérogation est motivée et tracée ; la caisse refuse de vendre un produit sans taux défini.
- **Réglages associés** : taux (liste de taux paramétrables, ex. 18 %, 0 % exonéré), taux par défaut, **prix saisis TTC ou HT**, arrondi (par ligne ou sur le total, règle documentée), libellés légaux, **date d'effet** du changement.
- **Règles de changement** : le changement de mode ou de taux est réservé à l'**Admin**, avec **confirmation, motif et date d'effet** ; il **ne modifie jamais les tickets passés** (chaque ticket garde le mode, les taux et les montants de TVA au moment de la vente, figés dans la chaîne de hachage) ; il est tracé dans l'audit et synchronisé vers la caisse ; si la caisse est hors ligne, elle applique la dernière configuration reçue (version et date visibles sur le Z).
- **Impact** : ticket, ticket de livraison, Z, rapports (CA HT, TVA collectée, CA TTC, par taux), export comptable, et interfaçage fiscal DGID éventuel s'adaptent automatiquement au mode actif.
- **Tests obligatoires** : calculs HT/TTC aux arrondis en FCFA entiers, changement de mode en cours de journée (avant/après), produit sans taux, remise sur ticket avec plusieurs taux, remboursement d'un ticket émis sous un autre mode.
