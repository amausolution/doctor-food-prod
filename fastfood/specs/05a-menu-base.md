# Spec — Menu et catalogue : BASE (Phase 1 / MVP)

> Fichier de spécification détaillée. Cadrage global dans `../PROMPT.md`.
Périmètre MVP : articles, catégorisation, variantes, modificateurs, menus/combos, suppléments, boissons de base (revendues et préparées), disponibilité, prix, allergènes, synchronisation. **Les packs, la consigne de bouteilles, l'import en masse et le menu du jour limité sont dans `05b-menu-avance.md` (Phase 2).**

### 4. Menu, catalogue & prix (gestion fine du menu)
**Objets du catalogue**
- **Article vendu** (ce que le client voit) : nom, catégorie, photo optionnelle, prix en FCFA entiers, code court/raccourci, code-barres, canaux de vente (comptoir, téléphone, livraison), poste de préparation (grill, friture, boissons…), TVA (voir « Configuration de la TVA »), statut (actif, masqué, épuisé, archivé).
- **Types d'articles** : *plat préparé* (a une recette), *produit revendu* (boisson en canette, eau : stock direct), *menu/combo*, *pack* (offre groupée), *supplément/option*, *service* (frais de livraison).
- **Catégorisation du menu** (plusieurs axes complémentaires, un article peut en cumuler) :
  - **Famille principale** (obligatoire) : *Nourriture*, *Boissons*, *Desserts*, *Accompagnements*, *Menus/Combos*, *Suppléments*, *Services* ; sert aux rapports « nourriture / boissons / suppléments ».
  - **Catégories d'affichage** hiérarchiques (ex. Nourriture > Burgers > Poulet ; Boissons > Jus naturels, Boissons > Sodas, Boissons > Eau, Boissons > Chaudes), **sur 3 niveaux max**, ordre personnalisable par glisser-déposer, couleurs et icônes pour l'écran tactile, **onglets rapides** et favoris.
  - **Catégorie de préparation** (poste cuisine : grill, friture, boissons, assemblage, pâtisserie) : détermine sur quel écran/ticket la ligne apparaît.
  - **Catégorie comptable/fiscale** : rattachement à un taux de TVA, à un compte analytique pour l'export comptable, aux rapports de marge.
  - **Étiquettes (tags)** libres et prédéfinies : *halal*, *végétarien*, *épicé*, *sans gluten*, *sans porc*, *nouveau*, *best-seller*, *promo*, *enfant*, *à partager*, *du jour* ; filtrables à la caisse et à l'écran client plus tard.
  - **Groupes de ventes** (déjeuner, dîner, petit-déjeuner, nuit) pour n'afficher que les articles pertinents selon l'horaire.
  - **Règles** : un article a **une** famille et **une** catégorie d'affichage principale (affichages secondaires possibles) ; une catégorie vide n'apparaît pas à la caisse ; **déplacer ou fusionner** une catégorie sans perdre l'historique ; **archivage** plutôt que suppression ; héritage des réglages (TVA, poste de préparation, disponibilité horaire) de la catégorie vers l'article, avec dérogation possible.
  - **Rapports par catégorisation** : CA, quantités, marge et food cost par famille, catégorie, tag et poste de préparation.
  - **Assistant** : création rapide d'un menu type pour fast-food (modèle préchargé : Burgers, Poulet, Sandwichs, Tacos, Pizzas, Accompagnements, Boissons, Desserts, Suppléments, Menus) modifiable ; import CSV avec colonnes famille/catégorie/tags.
- **Tailles et variantes** (petit/moyen/grand, 33 cl/50 cl) avec prix et recette propres à chaque variante.
- **Modificateurs** : groupes d'options (sauces, cuisson, retraits « sans oignon »), règles **min/max, obligatoire ou non, choix unique ou multiple**, prix d'option (0 ou supplément), **impact stock** (une option « fromage en plus » consomme 1 tranche), affichage en cuisine.
- **Menus/combos** : composition par **slots** (ex. 1 burger au choix + 1 accompagnement + 1 boisson) ; chaque slot liste les articles éligibles avec **supplément éventuel** ; prix du menu inférieur à la somme des éléments ; **répartition du prix du menu sur les composants** (pour le CA par produit, la TVA et la marge) ; chaque composant déduit son propre stock.
**Suppléments et extras (gestion complète)**
- Les **suppléments** (fromage, œuf, bacon, sauce, portion de frites en plus, piment, supplément viande, taille supérieure…) sont des **articles à part entière** : prix de vente en FCFA, **ingrédients et quantités consommés (impact stock)**, coût de revient, marge, TVA, catégorie, statut (actif/épuisé), ordre d'affichage.
- **Règles d'application** : suppléments autorisés **par article ou par catégorie**, quantité max (ex. 3 fromages), **gratuit/inclus** dans certains menus, prix différent selon la variante ou la taille, **rupture indépendante** (un supplément épuisé n'empêche pas la vente du plat), compatibilité (« pas de piment pour le menu enfant »).
- **Affichage** : ligne distincte sous le plat sur l'écran de saisie, le ticket client, le **ticket cuisine (très visible)** et le ticket de livraison ; **regroupement des suppléments** identiques ; pas de supplément « perdu » dans une note libre.
- **Suivi** : ventes de suppléments, **taux d'attache** (% de plats vendus avec supplément), CA et marge des suppléments, suppléments les plus demandés, **suggestion de vente additionnelle** (upsell) à la caisse (« ajouter fromage ? »).
- **Retraits d'ingrédients** (« sans oignon ») : déduisent ou non le stock selon le réglage, journalisés pour mesurer les demandes fréquentes.
**Boissons (gestion spécifique)**
- **Boissons en bouteille/canette** : article revendu avec stock direct (par pièce, par casier/pack), formats (33 cl, 50 cl, 1,5 L), **consigne des bouteilles consignées** (casiers, bouteilles vides retournées au fournisseur : suivi des consignes et des casiers).
- **Boissons préparées** (jus, bissap, gingembre, café/thé, milk-shake) : **recette** en ingrédients (concentré, sucre, glace, eau) avec rendement, tailles en cl.
**Disponibilité** : un article est **automatiquement indisponible** si un ingrédient clé est épuisé (calcul à partir du stock et de la recette) ; **mise en rupture manuelle** en un geste (caisse, cuisine) avec heure de reprise ; disponibilité par créneau horaire et par jour.
- **Prix** : prix de base, prix par canal (comptoir/téléphone/livraison), prix par plage horaire (happy hour), **planification** des changements de prix (date d'effet), historique des prix, **un ticket garde le prix du moment**.
- **Allergènes et infos** : 14 allergènes UE (et ceux d'usage local), description, temps de préparation estimé.
- **Synchronisation** : les modifications faites dans la PWA manager arrivent à la caisse par synchro ; la caisse affiche la **version du menu** ; en cas d'édition simultanée, dernier changement par champ avec journal des modifications (qui, quand, avant/après).
