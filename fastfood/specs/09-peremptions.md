# Spec — Gestion des péremptions (DLC/DDM)

> Fichier de spécification détaillée. À lire avant de travailler sur ce module. Le cadrage global est dans `../PROMPT.md`.

#### Gestion des péremptions (DLC/DDM) et alertes
- **Lots** : chaque réception crée un lot (produit/ingrédient, n° de lot, fournisseur, quantité, date de réception, **DLC** ou **DDM**, température à réception optionnelle). Un lot ouvert reçoit sa **DLC secondaire** (durée après ouverture ou préparation, ex. sauce ouverte = 3 jours, produit préparé = 24 h).
- **Sortie en FEFO** (First Expired, First Out) : la consommation par recette décrémente d'abord le lot qui périme le plus tôt, de façon **déterministe et cohérente après fusion hors ligne**.
- **Alertes de péremption paramétrables** par catégorie ou produit (valeurs par défaut) :
  - **J-7** : « à surveiller » (jaune), **J-3** : « à écouler » (orange), **J-1 / jour J** : « urgent » (rouge), **périmé** : bloquant (noir).
  - Seuils modifiables par produit (frais 3 j, surgelé 30 j, sec 14 j…).
- **Où s'affichent les alertes** :
  - **Caisse desktop** : bandeau/badge à l'ouverture de session de caisse, calcul **local sans Internet**.
  - **PWA cuisine** : liste « à utiliser en priorité », contrôle quotidien, pastille sur les produits concernés.
  - **PWA manager** : tableau de bord « Péremptions » (J-7, J-3, J-1, périmés), valeur du stock à risque, export.
  - **Notifications** : récapitulatif quotidien par e-mail au manager (via cron ou pseudo-cron du mutualisé), notification push PWA si disponible.
- **Produit périmé** : blocage de la vente d'un produit dont tous les lots sont périmés (avec avertissement et dérogation manager tracée), mise au rebut obligatoire avec **motif** (péremption, casse, retour) qui alimente le rapport des **pertes** et la marge réelle.
- **Actions suggérées** : promotion « anti-gaspi » (prix réduit planifié), plat du jour, transfert en priorité dans les recettes ; validation par le manager.
- **Contrôle de fraîcheur** : checklist quotidienne d'ouverture/fermeture (relevés de température, étiquetage, contrôle des DLC) signée par l'opérateur, historique conservé (traçabilité HACCP et exigences sanitaires locales).
- **Traçabilité** : recherche par n° de lot (quels produits vendus, quels fournisseurs) pour gérer un rappel produit ; étiquettes DLC imprimables (ESC/POS) avec date de préparation et date limite.
- Indicateurs : taux de perte par péremption, valeur détruite, top produits gaspillés, lots approchant leur DLC.
