# Spec — Connexion PWA et rôles (RBAC)

> Fichier de spécification détaillée. À lire avant de travailler sur ce module. Le cadrage global est dans `../PROMPT.md`.

### 10. Connexion PWA & rôles (RBAC)
- **Login obligatoire** pour toute la PWA : écran de connexion (identifiant + mot de passe), pas d'accès anonyme. Aucune donnée sensible n'est visible avant authentification.
- **Rôles** (extensibles, permissions fines vérifiées **côté serveur** et côté client) :

| Rôle | Accès PWA |
|---|---|
| **Admin** | Tout : utilisateurs et rôles, paramètres, catalogue, prix, stocks, rapports, audit, sauvegardes, appairage des postes |
| **Manager** | Catalogue, prix, stocks, personnel (hors admins), rapports, sessions de caisse et Z, validation des annulations/remboursements |
| **Cuisine** | Écran KDS uniquement (tickets, bump/recall, rupture de produit) |
| **Comptable** (lecture seule, optionnel) | Rapports, Z, exports |

- **Caisse desktop** : connexion séparée par PIN (caissier/manager) ; la PWA n'ouvre jamais de session de caisse. Un compte caissier **ne peut pas** se connecter à la PWA.
- **Sécurité des comptes** : mots de passe Argon2id/bcrypt, politique de mot de passe, **2FA (TOTP) obligatoire pour Admin et Manager**, verrouillage temporaire après échecs, limitation de débit, réinitialisation sécurisée, déconnexion et révocation de session à distance.
- **Sessions** : jeton d'accès **Sanctum de 15 minutes** (API sans cookie) + jeton de renouvellement rotatif en base avec détection de rejeu ; l'ancien jeton d'accès cesse de servir dès le renouvellement ; désactiver un compte coupe ses sessions immédiatement.
- **Cuisine hors ligne** : la tablette cuisine reste connectée via un **jeton d'appareil appairé** (révocable depuis l'admin) ou un PIN local ; elle fonctionne sans Internet, en réseau local. L'Admin/Manager exige une connexion en ligne (pas de modification sensible hors ligne).
- **Audit** : toute connexion, échec, changement de rôle, action sensible (prix, remboursement, suppression) est journalisée (qui, quand, depuis quel appareil/IP) dans un journal inaltérable.
- **Gestion des utilisateurs** (Admin) : création, désactivation, changement de rôle, réinitialisation 2FA, liste des appareils et sessions actives.
