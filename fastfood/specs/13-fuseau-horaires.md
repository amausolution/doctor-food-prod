# Spec — Fuseau horaire et horaires d'ouverture

> Fichier de spécification détaillée. À lire avant de travailler sur ce module. Le cadrage global est dans `../PROMPT.md`.

## Fuseau horaire et horaires d'ouverture
- **Fuseau : `Africa/Dakar` (UTC+0, sans heure d'été)**, paramétrable. Stocker tous les horodatages en **UTC** (ISO 8601) et ne convertir qu'à l'affichage ; ne jamais dépendre du fuseau du PC ou du navigateur ; tester avec un PC mal réglé.
- **Horloge fiable** : la caisse compare son heure à celle du serveur à chaque synchro, **alerte le manager si l'écart dépasse un seuil** (ex. 2 min) et enregistre la dérive ; toute vente reste horodatée avec l'heure locale **et** l'écart connu ; l'ordre des événements s'appuie sur les horloges hybrides (HLC), pas sur l'heure murale seule.
- **Horaires d'ouverture** paramétrables **par jour de la semaine**, avec plusieurs plages possibles (ex. 11:00–15:00 et 18:00–23:30), **jours fermés**, **jours fériés et fermetures exceptionnelles** (calendrier sénégalais préchargé, modifiable : fêtes civiles et religieuses à date variable, saisies manuellement), et horaires spéciaux (ramadan, événements).
- **Journée commerciale** : un service peut dépasser minuit ; la **journée commerciale** (et donc le **Z journalier**) est rattachée au jour d'ouverture, avec une **heure de coupure paramétrable** (ex. 05:00), et non au jour calendaire.
- **Usage des horaires dans le logiciel** :
  - **Commande téléphonique** : proposer uniquement des créneaux de retrait/livraison **dans les horaires d'ouverture**, avertir si le client demande une heure hors horaires ou trop proche de la fermeture (dernière commande X min avant la fermeture).
  - **Caisse** : rappel avant la fermeture (clôture de session à faire), alerte si une session reste ouverte au-delà de la fermeture ou depuis plus de N heures ; ouverture hors horaires autorisée seulement avec motif (manager).
  - **Prix** : plages horaires du « happy hour » et des menus du jour évaluées selon l'heure locale et la journée commerciale.
  - **Péremptions et checklists** : alertes J-7/J-3/J-1 calculées sur la **date locale** ; checklist d'ouverture et de fermeture proposées aux heures configurées.
  - **Cuisine** : tickets programmés déclenchés à l'heure prévue (en tenant compte du délai de préparation) ; minuteurs insensibles aux changements d'heure du PC.
  - **Rapports** : CA par heure et par créneau (déjeuner/dîner) selon l'heure locale ; export avec fuseau explicite.
  - **Affichage public** (plus tard) : horaires publiés pour la commande en ligne, statut « ouvert/fermé » calculé par le serveur.
- **Tests** : service passant minuit, Z rattaché à la bonne journée, changement d'heure du PC, caisse hors ligne plusieurs jours avec dérive d'horloge, jour férié mobile.
