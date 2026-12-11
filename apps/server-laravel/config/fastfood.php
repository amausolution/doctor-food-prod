<?php

return [
    // Durée de vie du jeton d'accès (secondes) et du jeton de renouvellement
    'access_ttl' => (int) env('ACCESS_TTL', 900),
    'refresh_ttl' => (int) env('REFRESH_TTL', 2592000),
    // Lot maximal de synchronisation (jamais plus de 500)
    'max_push_ops' => min(500, max(1, (int) env('MAX_PUSH_OPS', 500))),
    'max_payload_bytes' => 262144,
    'max_body_bytes' => 6 * 1024 * 1024,
    // Sauvegardes complètes de la base d'un poste (fichier compressé) : taille maximale et nombre conservé par poste
    'max_backup_bytes' => 64 * 1024 * 1024,
    'backup_keep' => 30,
    // Anti force brute : 5 échecs par identifiant et 30 par adresse sur 15 minutes
    'login' => ['window' => 900, 'max_per_user' => 5, 'max_per_ip' => 30],
    'pairing' => ['window' => 900, 'max_per_ip' => 10, 'code_ttl' => 900],
    'push' => ['window' => 60, 'max_per_device' => 120, 'lock_wait' => 5],
    'cors_origins' => array_values(array_filter(array_map('trim', explode(',', (string) env('CORS_ORIGINS', ''))))),
    'issuer' => env('APP_NAME', 'Fast-Food'),
];
