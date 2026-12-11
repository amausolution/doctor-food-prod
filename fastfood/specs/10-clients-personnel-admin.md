# Spec — Clients, personnel, administration/reporting, périmètre

> Fichier de spécification détaillée. À lire avant de travailler sur ce module. Le cadrage global est dans `../PROMPT.md`.

### 6. Clients & fidélité
- Fiche client, points, coupons, historique, protection des données personnelles (consentement, export, effacement).

### 7. Personnel
- Comptes, rôles (caissier, manager, cuisine, admin ; voir section 10), PIN rapide, badge, pointage, planning basique, journal d'audit inaltérable.

### 8. Administration & reporting — PWA manager (consultation et gestion, jamais d'encaissement)
- Gestion à distance : catalogue et prix, stocks, personnel et rôles, paramètres, annulations/remboursements soumis à validation, consultation des sessions de caisse et des Z, journal d'audit. Les modifications de catalogue se synchronisent vers la caisse.
- Tableau de bord : CA par heure/jour/produit/canal, panier moyen, top ventes, marge théorique vs réelle, pertes, performance cuisine (temps de préparation).
- Exports CSV/Excel/PDF. Tout calculable **localement** sur les données de la boutique ; sauvegarde et consultation à distance via le serveur.

### 9. Périmètre : un seul restaurant
- Un seul établissement, plusieurs postes (caisse(s), cuisine ; borne éventuelle plus tard). **Pas de multi-sites ni de franchise** : ne pas concevoir de multi-tenant, mais garder un identifiant d'établissement dans le modèle de données pour l'évolution future.
- Budget hébergement : **Infomaniak, environ CHF 10,91/mois (≈ 11–12 €, ≈ 7 000–8 000 FCFA)**, à confirmer à l'achat ; paiement par carte internationale probable (à vérifier). Latence vers l'Europe acceptable car la synchro est asynchrone.
