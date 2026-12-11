<?php

/**
 * Mots de passe : Argon2id avec les paramètres minimaux recommandés par l'OWASP (19 Mio, 2 itérations, 1 fil),
 * qui tiennent dans un hébergement mutualisé. HASH_DRIVER=bcrypt en repli si PHP n'a pas Argon2.
 */
return [
    'driver' => env('HASH_DRIVER', 'argon2id'),
    'bcrypt' => ['rounds' => env('BCRYPT_ROUNDS', 12), 'verify' => true, 'limit' => null],
    'argon' => ['memory' => 19456, 'threads' => 1, 'time' => 2, 'verify' => true],
    'rehash_on_login' => true,
];
