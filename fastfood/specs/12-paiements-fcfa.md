# Spec — Devise FCFA, espèces, mobile money, tickets

> Fichier de spécification détaillée. À lire avant de travailler sur ce module. Le cadrage global est dans `../PROMPT.md`.

## Devise et moyens de paiement (FCFA)
- **Pays : Sénégal. Devise : franc CFA BCEAO (XOF)**, code `XOF`, symbole affiché « FCFA ». **Aucune décimale** : tous les montants sont stockés en **entiers** (unité = 1 FCFA), jamais en nombres flottants. Affichage avec séparateur de milliers (ex. `12 500 FCFA`), prix du catalogue en FCFA entiers, calculs de TVA/remises arrondis de façon déterministe (règle d'arrondi documentée et testée).
- **Arrondi espèces** : paramétrable (au 5 FCFA ou 25 FCFA près si les petites pièces n'existent pas) ; l'écart d'arrondi est tracé dans le Z.
- **Coupures et pièces** : l'ouverture/clôture de caisse compte les **billets et pièces FCFA** réellement utilisés (billets 10 000, 5 000, 2 000, 1 000, 500 ; pièces 500, 250, 200, 100, 50, 25, 10, 5, 1) ; liste modifiable.
- **Espèces** : saisie rapide des montants remis (boutons de coupures), calcul automatique du **rendu monnaie**, ouverture du tiroir.
- **TVA** : voir « Configuration de la TVA » ; tous les montants affichés respectent le mode actif.
- **Mobile money** (**Wave** et **Orange Money** en priorité ; **Free Money** (Yas) en option ; opérateurs configurables, autres ajoutables) via l'abstraction `MobileMoneyProvider` :
  - **Mode manuel (par défaut, fonctionne hors ligne)** : le client paie sur le numéro marchand de l'opérateur choisi ; le caissier saisit la **référence de transaction** et/ou les 4 derniers chiffres du numéro payeur, le montant et l'opérateur ; la vente est enregistrée avec statut « à rapprocher ».
  - **Rapprochement** : écran de réconciliation avec le relevé de l'opérateur (import CSV/saisie), détection des écarts, paiements non retrouvés, doublons de référence refusés ; justificatif conservé.
  - **Mode automatique (plus tard, si l'API de l'opérateur est disponible)** : requête de paiement (push USSD ou QR) depuis la caisse, confirmation par callback/polling via le serveur ; **jamais bloquant** : repli sur le mode manuel si Internet ou l'API sont indisponibles.
  - Paiements **mixtes** (partie espèces, partie mobile money) ; remboursement mobile money tracé (manuel).
  - Frais d'opérateur optionnels pour le calcul de marge ; Z et rapports ventilés **espèces / chaque opérateur**.
- **Hors ligne** : l'encaissement mobile money manuel et espèces fonctionnent sans Internet ; la vérification se fait ensuite par rapprochement.
- **Antifraude** : référence de transaction unique par paiement, alerte si réutilisée, seuil au-delà duquel un manager doit valider un mobile money non vérifié.
- **Tickets** : imprimante **thermique 58 mm ou 80 mm** (configurable), mise en page lisible (nom du restaurant, adresse, téléphone, n° de ticket, date/heure, lignes, total en FCFA, mode de paiement, rendu), police et accents, **logo** monochrome, **coupe automatique**, option **ticket cuisine** et **ticket de livraison** ; option d'envoi du ticket par **SMS/WhatsApp** plus tard.
