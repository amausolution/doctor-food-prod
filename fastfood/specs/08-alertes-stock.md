# Spec — Alertes intelligentes de stock et phase d'observation

> Fichier de spécification détaillée. À lire avant de travailler sur ce module. Le cadrage global est dans `../PROMPT.md`.

#### Alertes intelligentes sur les ingrédients, entrées et sorties
Objectif : **détecter tôt et expliquer** les ruptures, les gaspillages, les erreurs et les fraudes, sans noyer le manager sous les notifications. Moteur d'alertes **local (exécuté sur la caisse, sans Internet)**, complété côté serveur pour les rapports ; **règles + statistiques simples et explicables** (pas de boîte noire, pas d'IA externe obligatoire).

**1. Prévision de consommation et rupture**
- Consommation moyenne par ingrédient calculée sur l'historique récent, **pondérée par jour de la semaine et par créneau** (le vendredi soir ≠ le lundi midi), tendance, jours fériés et événements (ramadan, Tabaski, matchs, fêtes) marqués par le manager.
- **Jours de stock restants** (« il reste 1,5 jour de poulet ») et **rupture prévue** avant le prochain service ou avant la prochaine livraison fournisseur (délai connu) ; alerte **« commander maintenant, quantité suggérée X »**.
- **Seuils mini adaptatifs** : proposés automatiquement d'après consommation et délai ; le manager valide ou ajuste.
- Alerte spécifique **« ingrédient critique »** (ex. pain, poulet, huile) : si un seul manque bloque plusieurs plats, la liste des **plats impactés** est affichée et ces plats passent en rupture automatique.

**2. Surveillance des sorties (consommation anormale)**
- **Écart théorique/réel** : sorties théoriques (ventes × recettes) comparées au stock réel (inventaires, comptages rapides) ; alerte si l'écart dépasse un seuil en quantité **et** en valeur FCFA, avec l'historique de l'écart par ingrédient.
- **Sur-consommation** par rapport à la normale (ex. +30 % d'huile sur 3 jours) ; **sorties sans vente** (pertes déclarées inhabituelles, répétition par le même opérateur, créneau suspect) ; **sorties juste sous le seuil de validation** répétées.
- **Pertes et casse** : fréquence ou valeur anormale, par ingrédient, par opérateur, par poste ; alerte de **gaspillage récurrent** (ex. pain jeté chaque soir → suggérer de réduire la commande).
- **Ventes/ingrédients incohérents** : plat vendu sans recette, recette obsolète, rendement mal paramétré (alerte « la recette consomme plus que prévu »).
- **Annulations et remboursements** suspects (taux élevé, après impression du ticket cuisine, par opérateur) qui faussent la consommation.

**3. Surveillance des entrées (réceptions et achats)**
- Réception **sans bon de commande**, quantité reçue différente de celle commandée ou de celle du bon de livraison, **doublon de réception**, réception hors jours habituels du fournisseur.
- **Prix d'achat anormal** (hausse > X % vs moyenne, écart entre fournisseurs) et **impact sur la marge** des plats concernés avec proposition de réajuster le prix de vente.
- **DLC trop courte à la réception** (produit livré avec moins de N jours), absence de DLC/lot, température hors plage, produit refusé non tracé.
- **Surstock** et **stock dormant** (aucune sortie depuis N jours, risque de péremption), commande excessive par rapport à la consommation.
- **Livraison en retard** ou non reçue par rapport à la date prévue ; fournisseur à surveiller (retards et écarts répétés).

**4. Intelligence de l'alerte (qualité plutôt que quantité)**
- **Priorités** : *critique* (rupture imminente d'un ingrédient clé, produit périmé, fraude probable), *important*, *information* ; couleurs et sons distincts ; **regroupement** des alertes liées (un seul message « 3 ingrédients du poulet braisé bientôt en rupture »).
- **Explication systématique** : chaque alerte indique **pourquoi** (données et calcul), **l'ampleur en FCFA**, **l'action suggérée** et un bouton pour agir (commander, déclarer une perte, lancer un inventaire, voir les mouvements).
- **Anti-fatigue** : dédoublonnage, **mise en veille** (snooze), « ne plus alerter pour cet ingrédient jusqu'à… », seuils d'importance configurables, résumé quotidien plutôt qu'une alerte par événement non urgent ; une alerte résolue automatiquement quand la cause disparaît.
- **Apprentissage léger et contrôlé** : les seuils s'ajustent avec l'historique (moyenne et écart-type par jour/créneau) ; le manager peut marquer une alerte comme **« normal »** (faux positif) pour affiner ; aucun ajustement sans trace ni possibilité de revenir aux valeurs par défaut.
- **Suivi** : chaque alerte a un statut (nouvelle, vue, prise en charge, résolue, ignorée avec motif), un responsable, une date ; **historique et statistiques** (alertes par ingrédient, délai de traitement).
- **Droits** : alertes de fraude visibles seulement du manager/admin ; le caissier ne voit que les alertes opérationnelles (rupture, DLC).

**4 bis. Phase d'observation (démarrage à froid)**
Au début, l'historique est insuffisant : le moteur **n'alerte pas de façon agressive** et apprend d'abord.
- **Durée** : **2 à 4 semaines** (paramétrable, 3 par défaut), ou jusqu'à atteindre un **volume minimal de données** par ingrédient (ex. ≥ 14 jours de ventes et ≥ 2 inventaires) ; la fin est **décidée par le manager** (le logiciel la propose, ne l'impose pas).
- **Statut visible** : bandeau « Phase d'observation — semaine 2 sur 3 » dans la PWA manager, avec un **indice de confiance par ingrédient** (faible / moyen / bon) selon la quantité et la régularité des données.
- **Comportement pendant l'observation** :
  - Les **alertes statistiques** (prévision de rupture, sur-consommation, écart anormal, prix anormal) sont calculées mais **affichées en mode « observation »** : discrètes, étiquetées « à confirmer », **sans notification push/WhatsApp/e-mail** et **sans mise en rupture automatique**.
  - Les **alertes à règle fixe et sûres restent actives dès le premier jour** : produit **périmé** et DLC (J-7/J-3/J-1), **stock à zéro ou négatif**, seuils mini **saisis à la main**, réception sans bon, doublon de réception.
  - **Seuils manuels de départ** : à la configuration initiale, le manager saisit le stock initial (inventaire d'ouverture obligatoire), un **seuil mini et un stock cible par ingrédient** (valeurs proposées par défaut selon la catégorie) ; ils servent tant que les seuils adaptatifs ne sont pas validés.
  - **Aucune alerte de fraude ou d'accusation d'opérateur** pendant l'observation : seules des anomalies de **processus** (ex. recette manquante) sont signalées.
- **Apprentissage guidé** : chaque alerte « observation » propose **« Utile » / « Normal (faux positif) » / « Seuil à ajuster »** ; ces retours servent à calibrer les seuils ; un **inventaire tournant hebdomadaire** est suggéré pour fiabiliser les écarts ; les recettes aberrantes (rendement, quantités) sont signalées à corriger.
- **Calibrage** : à la fin de la phase, un **rapport de bilan** présente par ingrédient la consommation moyenne par jour/créneau, le seuil mini et le stock cible **proposés**, le taux de faux positifs observé, les recettes à corriger et les ingrédients à faible confiance ; le manager **valide, modifie ou rejette** chaque proposition.
- **Passage en mode actif** : activation **progressive, ingrédient par ingrédient** ou par catégorie ; les ingrédients à faible confiance restent en observation ; possibilité de **revenir en observation** pour un ingrédient (changement de fournisseur, de recette, nouvelle saison) ; un nouvel ingrédient ou un nouveau plat démarre automatiquement en observation.
- **Traçabilité** : début, fin, décisions et seuils retenus enregistrés dans l'audit ; les données d'observation sont conservées (pas de reset).
- **Hors ligne** : l'état d'observation (par ingrédient) est stocké localement et synchronisé ; deux postes ne peuvent pas diverger sur ce statut (valeur du serveur prioritaire après synchro).

**5. Où et comment l'alerte arrive**
- **Caisse (hors ligne)** : bandeau et pastille, alerte bloquante seulement pour ce qui concerne la vente (rupture, périmé) ; **cuisine** : liste « à préparer/à commander/à utiliser en priorité ».
- **PWA manager** : tableau de bord d'alertes avec filtres, graphiques de consommation et d'écarts, liste d'achats suggérée (exportable PDF/WhatsApp).
- **Notifications** : push PWA, e-mail, et **résumé WhatsApp/SMS** optionnel au manager (envoi via le serveur quand Internet est disponible) ; **heures calmes** configurables (pas de notification la nuit sauf critique).
- **Hors ligne** : les alertes sont **calculées et affichées localement** ; elles se synchronisent ensuite avec le serveur sans doublon.

**6. Tests obligatoires pour les alertes**
- Rupture prévue correcte sur un historique simulé (semaine type + jour férié) ; alerte « ingrédient critique » qui met automatiquement les plats concernés en rupture ; écart théorique/réel avec fraude simulée (sorties sans vente) ; réception avec écart de quantité et hausse de prix ; **aucun doublon d'alerte après synchro de deux postes** ; alerte résolue automatiquement après réception ; vérification du **taux de faux positifs** sur un jeu de données de référence (objectif documenté, ex. < 10 %) ; **phase d'observation** : aucune notification ni rupture automatique statistique pendant la phase, mais alertes périmé/stock à zéro actives ; démarrage à froid avec seuils manuels ; passage progressif en mode actif ingrédient par ingrédient ; retour en observation d'un ingrédient ; synchro du statut entre deux postes.
