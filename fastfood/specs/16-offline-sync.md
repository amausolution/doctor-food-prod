# Spec — Exigences offline-first et synchronisation

> Fichier de spécification détaillée. À lire avant de travailler sur ce module. Le cadrage global est dans `../PROMPT.md`.

## Exigences offline-first (critiques)
1. **Toute action métier fonctionne sans réseau** : ouverture de session de caisse, vente, encaissement espèces, ouverture du tiroir, clôture, impression, KDS local.
2. Écritures **local d'abord**, immédiates ; envoi asynchrone via une **outbox** persistante avec retry exponentiel et idempotence (clé d'opération).
3. **Numérotation des tickets** sans collision hors ligne (préfixe poste + séquence locale, séquence fiscale légale gérée par le poste/hub).
4. **Conflits** : stratégie documentée par entité (commandes = append-only ; stock = somme d'événements ; catalogue = LWW par champ avec serveur prioritaire). Aucune perte silencieuse ; écran de résolution pour les cas ambigus.
5. **Indicateur d'état** clair : en ligne / hors ligne / synchronisation / erreurs, nombre d'opérations en attente.
6. Synchronisation **différentielle** (curseur par table/poste), compression, reprise après coupure, protection contre les horloges décalées.
7. Chiffrement des données locales au repos, effacement à distance d'un appareil perdu, appairage sécurisé des postes.
8. Sauvegarde/restauration locale (export chiffré) et migrations de schéma versionnées (local **et** serveur, avec compatibilité ascendante entre versions d'app).
9. Le Service Worker met en cache l'app shell, assets, catalogue ; stratégie de mise à jour sans interrompre un service en cours.
10. Mode dégradé : si la base locale est corrompue, restauration depuis le dernier snapshot + rejeu de l'outbox.
