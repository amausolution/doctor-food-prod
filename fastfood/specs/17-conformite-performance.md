# Spec — Conformité Sénégal, sécurité, performance

> Fichier de spécification détaillée. À lire avant de travailler sur ce module. Le cadrage global est dans `../PROMPT.md`.

## Conformité & métier
- **Conformité Sénégal (DGID)** : TVA **configurable** (voir « Configuration de la TVA » ; 18 % proposé par défaut, jamais codé en dur) ; ticket avec **NINEA**, **RCCM**, raison sociale, adresse, téléphone, et lignes de TVA **uniquement si la TVA est activée** ; numérotation continue et inaltérable des tickets, chaînage de hachage, clôtures journalières/mensuelles (Z), archivage des données de vente sur la durée légale. **Facturation électronique / normalisée** : l'administration fiscale sénégalaise met en place des obligations de facturation normalisée et de logiciels certifiés ; **vérifie les exigences DGID en vigueur** et prévois un **module d'interfaçage fiscal désactivé par défaut** (envoi des factures/tickets à la plateforme de l'administration, signature/QR code sur le ticket), activable sans refonte. Ne pas coder en dur les règles ; les documenter dans une checklist de conformité à valider avec un comptable ou la DGID.
- Ticket de caisse conforme (mentions légales : NINEA, RCCM, TVA si activée ; option ticket par WhatsApp/SMS), protection des données personnelles selon la **loi sénégalaise (loi 2008-12, Commission de Protection des Données Personnelles – CDP : déclaration/autorisation à prévoir)**, accessibilité WCAG 2.1 AA.
- Sécurité : OWASP, rôles/permissions fins, rate limiting, audit, secrets hors code.

## Performance
- Démarrage < 3 s, ajout d'article < 100 ms, encaissement < 1 s, fonctionnement fluide sur matériel modeste (PC Windows 10 entrée de gamme pour la caisse, tablette Android entrée de gamme pour la cuisine).
- Catalogue de 2 000 produits et 1 M de commandes locales sans dégradation (index, pagination, archivage).
