# Spec — Critères de réussite (recette)

> Fichier de spécification détaillée. À lire avant de travailler sur ce module. Le cadrage global est dans `../PROMPT.md`.

## Critères de réussite
**Caisse**
- Impossible d'encaisser sans session de caisse ouverte ; impossible de clôturer sans comptage.
- Chaque paiement espèces ouvre le tiroir en < 500 ms, y compris en mode avion, sur le poste desktop ; chaque ouverture est tracée.
- Le Z concilie ventes espèces, mouvements, fond de caisse et écart de comptage au franc près.

**Offline et synchronisation**
- Une vente complète (commande → paiement → ticket → clôture) fonctionne **en mode avion** sur le poste caisse desktop ; la PWA cuisine continue d'afficher et de traiter les tickets reçus en réseau local sans Internet.
- Après 8 h hors ligne sur 3 postes, la resynchronisation ne produit **aucun doublon, aucune perte, aucun écart de stock**.

**Commande téléphonique**
- Aucun créneau de retrait n'est proposé hors horaires d'ouverture.
- Un caissier crée une commande téléphonique pour un client connu (recherche par numéro) en moins de 30 secondes ; elle apparaît en cuisine avec l'heure de retrait, même sans Internet.

**Menu, suppléments et analyses**
- Le manager reçoit des **propositions de packs** (produits souvent associés, produits à écouler) avec prix conseillé et marge estimée, qu'il valide ; un pack se vend à prix fixe avec éclatement correct du stock et de la TVA, et la caisse suggère le pack adapté au panier.
- Le menu est organisé par famille, catégories (3 niveaux max), poste de préparation et tags ; une ligne apparaît sur le bon écran/ticket cuisine selon sa catégorie de préparation ; les rapports se filtrent par famille, catégorie et tag.
- Un supplément s'ajoute à un plat avec son prix, sa consommation de stock et sa ligne propre sur le ticket cuisine ; il peut être en rupture sans bloquer le plat.
- Les classements (plats, boissons, suppléments, ingrédients) sont corrects, y compris pour les articles vendus en menu, et identiques sur la caisse et la PWA après synchronisation.

**Alertes de stock**
- Pendant les 2 à 4 premières semaines (phase d'observation), les alertes statistiques sont discrètes et sans notification, tandis que les alertes périmé et stock à zéro restent actives ; à la fin, un bilan propose les seuils que le manager valide.
- Une rupture d'ingrédient est prévue avec ses jours de stock restants et une quantité de commande suggérée ; les plats impactés passent en rupture automatiquement ; une sortie anormale ou une réception avec écart de prix ou de quantité génère une alerte expliquée (cause, valeur en FCFA, action), sans doublon et sans Internet.

**Péremptions**
- Un lot à J-7, J-3 ou J-1 déclenche l'alerte correspondante à la caisse et à la cuisine **sans Internet** ; la consommation suit l'ordre FEFO ; un produit entièrement périmé est bloqué à la vente (dérogation manager tracée).

**Utilisabilité et sécurité**
- Un caissier novice est autonome en moins de 15 minutes.
- Un caissier ne peut pas se connecter à la PWA ; Admin et Manager exigent la 2FA ; aucune donnée sensible n'est lisible sans authentification.
