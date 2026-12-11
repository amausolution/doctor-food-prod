<?php

namespace App\Support;

final class PasswordPolicy
{
    private const COMMON = ['password', 'motdepasse', '123456789012', 'azertyuiop12', 'qwertyuiop12', 'administrateur', 'changeme1234'];

    /** @return list<string> problèmes (vide = mot de passe accepté) */
    public static function errors(string $plain, string $username = ''): array
    {
        $e = [];
        if (mb_strlen($plain) < 12) {
            $e[] = '12 caractères minimum';
        }
        if (preg_match('/\p{L}/u', $plain) !== 1 || preg_match('/\d/', $plain) !== 1) {
            $e[] = 'au moins une lettre et un chiffre';
        }
        if ($username !== '' && mb_stripos($plain, $username) !== false) {
            $e[] = "ne doit pas contenir l'identifiant";
        }
        if (in_array(mb_strtolower($plain), self::COMMON, true)) {
            $e[] = 'mot de passe trop courant';
        }

        return $e;
    }
}
