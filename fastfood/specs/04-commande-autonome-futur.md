# Spec — Commande client autonome (futur, hors MVP)

> Fichier de spécification détaillée. À lire avant de travailler sur ce module. Le cadrage global est dans `../PROMPT.md`.

### 3. Prise de commande client autonome (futur, hors MVP)
- **Pas pour l'instant** : seule la commande par téléphone, saisie en caisse, est prévue (voir section Caisse). Ne rien développer ici avant validation, mais **préparer l'architecture** (champ `channel`, API de commande idempotente, statuts de commande, catalogue publiable).
- Évolutions possibles : borne en libre-service (plein écran, multilingue, accessible, upsell), page de **commande en ligne / click-and-collect** (application web publique distincte de la PWA admin/cuisine, sans accès aux données sensibles), écran d'appel des commandes prêtes.
- Toute commande externe arriverait en **file d'attente validée par la caisse/le manager** avant envoi en cuisine, avec paiement en ligne optionnel.
