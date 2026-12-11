# Spec — Caisse (POS), commande téléphonique, session de caisse, tiroir

> Fichier de spécification détaillée. À lire avant de travailler sur ce module. Le cadrage global est dans `../PROMPT.md`.

### 1. Caisse (POS) — application desktop uniquement
- Prise de commande rapide : catégories, produits, **modificateurs** (sans oignon, supplément fromage), **menus/combos** avec choix obligatoires, tailles, notes libres.
- Types : sur place, à emporter, livraison, drive ; canaux : comptoir, **téléphone** (voir ci-dessous). Numéro de commande / chevalet.
- Remises (%, montant, code promo), offerts, annulations avec motif et droit manager.
- Paiements multiples/fractionnés (voir « Devise et moyens de paiement ») : **espèces** (rendu monnaie) et **mobile money**, avoir. Pas de carte bancaire ni de titres-restaurant pour l'instant (abstraction prête pour les ajouter).
- Fonctions : mise en attente, fusion/scission de tickets, réimpression, remboursement, **Z de caisse**.

#### Commande par téléphone (canal actuel)
- Pour l'instant, **les clients commandent par téléphone** : la commande est saisie **à la caisse desktop** par le caissier (canal « Téléphone »), jamais par le client lui-même.
- Écran de saisie rapide : recherche client par **numéro de téléphone** (format sénégalais `+221 7X XXX XX XX`, saisie avec ou sans indicatif, normalisation automatique) (fiche créée à la volée si inconnu : nom, téléphone, adresse si livraison, notes), historique et « dernière commande » pour recommander en un geste.
- Choix du mode : **à emporter** (heure de retrait promise), **livraison** (adresse **par quartier + point de repère**, car les adresses postales précises sont rares ; **localisation WhatsApp/lien Google Maps** collable dans la fiche ; frais, zone) ou sur place ; **heure de préparation prévue** et délai estimé affichés au client au téléphone.
- Commande **payable plus tard** : statut « à payer au retrait/à la livraison » ; le paiement s'encaisse ensuite en caisse (session obligatoire, tiroir si espèces). Option de prépaiement par mobile money (push USSD/lien) plus tard.
- La commande part **immédiatement en cuisine** (ou à l'heure prévue : tickets programmés), avec indicateur « téléphone » et heure de retrait sur l'écran cuisine.
- Suivi : liste des commandes téléphoniques du jour (en préparation, prête, remise/livrée, annulée), **numéro d'appel** unique, rappel client possible, **annulation/modification** avec droit manager et trace d'audit.
- **Livraison** (si activée par le restaurant) : zones et frais par zone/distance minimum de commande, créneau, affectation à un **livreur** (nom, statut : en route / livré / échec), ticket de livraison imprimé (adresse, montant à encaisser), encaissement à la remise avec rapprochement en caisse. Désactivable : si le restaurant ne livre pas, ces écrans n'apparaissent pas.
- Anti-abus : liste de numéros bloqués, compteur de commandes non retirées par client.
- Fonctionne **hors ligne** comme toute vente (fiches clients synchronisées en local).
- **Évolutif** : le modèle de commande est indépendant du canal (`channel` = comptoir | téléphone | borne | web | livraison-tierce) pour ajouter plus tard la commande en ligne ou la borne sans refonte.

#### Caisse obligatoire (session de caisse)
- **Aucune vente n'est possible sans session de caisse ouverte** sur le poste : à l'ouverture, saisie du fond de caisse (comptage par coupures), opérateur identifié (PIN), poste et tiroir associés. Écran de vente verrouillé tant que la session n'est pas ouverte.
- Une session = un opérateur + un tiroir. Pas de partage de tiroir entre deux sessions simultanées ; changement d'opérateur = clôture/transfert avec comptage.
- Mouvements de caisse tracés : entrées/sorties d'espèces (dépôt coffre, achat dépannage, pourboire), avec motif et droit manager.
- **Clôture** : comptage par coupures, calcul de l'écart théorique/réel, justification obligatoire au-delà d'un seuil, génération du **Z**, impossible de clôturer avec des tickets en attente ou des paiements non soldés.
- Tout fonctionne hors ligne ; ouverture/clôture/mouvements entrent dans le journal d'audit inaltérable et dans la chaîne de hachage fiscale.

#### Ouverture physique du tiroir-caisse
- Abstraction `CashDrawer` avec drivers : impulsion ESC/POS via imprimante ticket (RJ11/RJ12, commande `ESC p`), tiroir USB/série direct, tiroir réseau.
- **Ouverture automatique après chaque vente payée en espèces** (et à l'ajout d'un mouvement de caisse « sortie/entrée », à l'ouverture/clôture pour comptage). **Pas d'ouverture pour un paiement 100 % mobile money**, sauf configuration.
- Ouverture manuelle (« No sale ») réservée aux rôles autorisés : motif obligatoire, journalisée (qui, quand, pourquoi), compteur de non-ventes visible dans le Z.
- Capteur d'état du tiroir si disponible : alerte si tiroir resté ouvert > N secondes, ou ouvert sans événement de vente.
- Séquence après paiement espèces : valider le paiement → enregistrer la vente localement → impulsion d'ouverture + impression du ticket → affichage du **rendu monnaie** à l'écran (et sur l'afficheur client). Un échec matériel (tiroir/imprimante hors ligne) **ne bloque jamais la vente** : file de réessai, bouton « Rouvrir le tiroir », alerte et trace dans l'audit.
- Test matériel intégré dans les paramètres (ouvrir le tiroir, imprimer un ticket test), configuration par poste.
- Raccourcis clavier, scan code-barres, recherche instantanée, mode « un geste » pour les produits fréquents.
