# Spec — Analyse des ventes et de la consommation

> Fichier de spécification détaillée. À lire avant de travailler sur ce module. Le cadrage global est dans `../PROMPT.md`.

#### Analyse des ventes et de la consommation (produits, ingrédients, suppléments)
Tableaux de bord dans la PWA manager (aussi disponibles en version locale simplifiée à la caisse), filtres par **période, jour, créneau (déjeuner/dîner), canal (comptoir/téléphone/livraison), catégorie** ; calculs locaux, hors ligne.
- **Plats et boissons les plus vendus** : classement par **quantité**, **chiffre d'affaires** et **marge** ; séparation **nourriture / boissons / suppléments / menus** ; évolution jour/semaine/mois, comparaison à la période précédente ; **heures de pointe par produit**.
- **Ingrédients les plus utilisés** : classement par **quantité consommée** et par **valeur en FCFA**, part de chaque plat dans la consommation, **ingrédients critiques** (ceux dont dépendent le plus de plats), consommation moyenne par jour et par créneau (alimente les prévisions et alertes).
- **Suppléments** : top suppléments, taux d'attache, CA et marge des suppléments, suppléments à promouvoir ou à retirer (peu vendus, faible marge).
- **Ingénierie de menu** : classement automatique de chaque article en **vedette** (très vendu et très rentable), **populaire** (très vendu, peu rentable : à réajuster), **à pousser** (rentable, peu vendu), **à revoir/retirer** (peu vendu, peu rentable) avec suggestion d'action ; analyse **ABC / Pareto** (20 % des produits pour 80 % du CA).
- **Associations** : produits souvent commandés ensemble (ex. burger + boisson + frites) pour construire de **meilleurs menus et suggestions**.
- **Rentabilité** : **coût matière (food cost) par plat** et global, marge théorique contre réelle (écart expliqué par les pertes), plats vendus à perte ou sous la marge cible.
- **Produits lents / morts** : articles et ingrédients sans mouvement depuis N jours (risque de péremption ou de menu inutile).
- **Export** CSV/Excel/PDF, **impression** d'un récapitulatif quotidien/hebdomadaire, partage par WhatsApp ; **« Top 10 »** affichables sur l'écran manager à la fermeture.
- **Fiabilité** : les chiffres s'appuient sur les ventes réelles synchronisées ; les articles archivés ou renommés restent dans l'historique ; les menus sont **éclatés par composant** pour que les produits vendus en menu comptent aussi dans les classements (avec indication « vendu seul / en menu »).
