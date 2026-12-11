<?php

namespace App\Support;

use RuntimeException;

/** Erreur métier renvoyée en JSON : {"error":{"code":…,"message":…}} (contrat figé avec la caisse). */
class ApiException extends RuntimeException
{
    /**
     * @param  array<string,string>  $headers
     * @param  array<string,mixed>  $extra  champs ajoutés dans l'objet « error »
     */
    public function __construct(
        public readonly int $status,
        public readonly string $errorCode,
        string $message,
        public readonly array $headers = [],
        public readonly array $extra = [],
    ) {
        parent::__construct($message);
    }
}
