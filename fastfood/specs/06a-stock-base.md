# Spec — Stocks : BASE (Phase 1 / MVP)

> Fichier de spécification détaillée. Cadrage global dans `../PROMPT.md`.
Périmètre MVP : articles de stock, unités, fournisseurs (fiche), recettes, décrémentation à la vente, stock par événements (cohérent hors ligne), réceptions, pertes, inventaire. **Commandes suggérées, production interne, alertes, pilotage et rapports avancés sont dans `06b-stock-avance.md` (Phase 2/3).**

### 5. Stocks & achats (gestion fine du stock)
**Modèle de stock**
- **Articles de stock** distincts des articles vendus : *ingrédient* (poulet, pain, huile), *produit revendu* (boisson), *produit semi-fini* (sauce maison, pâte marinée), *emballage/consommable* (boîtes, sachets, serviettes).
- **Unités et conversions** : unité de stock, d'achat et de recette (ex. achat en carton de 24, stock en pièces, recette en grammes ; sac de 25 kg → grammes) ; conversions vérifiées, arrondis maîtrisés, **aucune quantité en flottant imprécis** (stocker en plus petite unité entière : g, ml, pièce).
- **Emplacements** : réserve, congélateur, chambre froide, cuisine/ligne ; **transferts** entre emplacements tracés.
- **Fournisseurs** : fiche, produits proposés, prix d'achat historiques, délais, jours de livraison, conditions de paiement (comptant, crédit, **Wave/Orange Money/espèces**).
**Recettes (fiches techniques)**
- Ingrédients, quantités par portion, **rendement et pertes de préparation** (ex. 1 kg de poulet cru = 700 g cuit), sous-recettes (sauce maison utilisée dans plusieurs plats), **coût de revient par portion** en FCFA, **marge théorique** et alertes si la marge passe sous un seuil.
- La **vente décrémente automatiquement le stock** selon la recette, la variante, les modificateurs et les composants de menu ; une **annulation ou un remboursement** restitue le stock selon qu'il est réutilisable ou perdu (choix tracé).
- **Stock ne bloque pas la vente** par défaut : si le stock théorique est à zéro, **avertissement** (et option de blocage configurable par article) ; le stock négatif est autorisé, signalé et corrigé à l'inventaire.
**Mouvements et événements (cohérence hors ligne)**
- Le stock est **calculé à partir d'événements** (réception, vente, perte, casse, péremption, transfert, correction d'inventaire, production), jamais écrasé ; chaque événement a son auteur, son motif et un identifiant idempotent ; après fusion de plusieurs postes hors ligne, le stock est **identique** partout.
- **Réceptions** : bon de livraison saisi (quantités, prix, lot, DLC) avec contrôle par rapport au bon de commande, écarts signalés, photo du bon optionnelle ; mise à jour du **coût moyen pondéré** (CMP) de l'article.
- **Pertes et casse** : déclaration avec motif (péremption, casse, erreur de préparation, vol suspecté, offert/personnel/repas staff) et valeur en FCFA.
- **Inventaires** : complet ou **tournant** (par catégorie/emplacement), saisie sur tablette/PC même hors ligne, comptage à l'aveugle optionnel, **écart théorique/réel** valorisé en FCFA, validation par le manager, justification obligatoire au-delà d'un seuil, correction par événement (jamais d'édition directe).

**Tests obligatoires (base)**
- Conversions d'unités et arrondis ; recette + variante + modificateurs + menu ; vente puis annulation ; réception avec coût moyen pondéré ; **deux postes vendant hors ligne le même article puis fusion** (stock exact) ; inventaire avec écart ; rupture automatique d'un article quand un ingrédient tombe à zéro.
