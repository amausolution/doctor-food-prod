# Spec — Stocks : AVANCÉ (Phase 2 et 3)

> Fichier de spécification détaillée. Cadrage global dans `../PROMPT.md`.
À ne commencer qu'après validation du MVP. Prérequis : `06a-stock-base.md`.

- **Commandes fournisseurs** : suggestions automatiques selon **seuil mini, stock cible, consommation moyenne et délai de livraison** ; bon de commande imprimable/partageable (PDF, WhatsApp) ; suivi (commandée, partiellement reçue, reçue).
- **Production interne** : fabrication d'un semi-fini (ex. 5 L de sauce) qui consomme des ingrédients et crée un lot du produit fini.
- **Alertes** : stock sous le seuil mini, rupture imminente (jours de stock restants), écart d'inventaire anormal, consommation inhabituelle, prix d'achat en hausse.
**Pilotage et rapports**
- État du stock valorisé (en FCFA), **mouvements par article**, **food cost** (coût matière / CA), marge réelle vs théorique, top des pertes, rotation, articles dormants, historique des prix d'achat, suggestions d'achat.
- Les rapports de stock s'affichent dans la PWA manager ; la **caisse conserve le stock en local** et fonctionne sans Internet.



**Tests obligatoires (ensemble, y compris packs, catégories, suppléments et analyses)**
- **Pack exemple Hamburger 1 700 + Coca 600 vendu 2 000** : économie 300, parts 1 478 + 522 = 2 000 exactement, TVA par part, marge, stock des deux composants, rupture de la canette, annulation partielle, changement de prix du Coca sans altérer les anciens tickets ; Packs (éclatement stock/TVA, marge minimum, disponibilité selon stock, validité horaire, cumul avec remise, proposition au manager et au caissier) ; Catégorisation (héritage de TVA/poste, déplacement/fusion de catégorie, tags, archivage) ; Suppléments (stock, rupture indépendante, menu, variantes) ; classement des plus vendus avec menus éclatés ; consigne de bouteilles ; Conversions d'unités et arrondis ; recette + variante + modificateurs + menu ; vente puis annulation ; réception avec CMP ; **deux postes vendant hors ligne le même article puis fusion** (stock exact) ; inventaire avec écart ; rupture automatique d'un article quand un ingrédient tombe à zéro ; import CSV du menu.
