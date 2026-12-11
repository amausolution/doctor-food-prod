<?php

namespace App\Enums;

enum Role: string
{
    case Admin = 'admin';
    case Manager = 'manager';
    case Cashier = 'cashier';
    case Kitchen = 'kitchen';
    case Accountant = 'accountant';

    /** Les caissiers n'ont jamais accès à la PWA : ils utilisent le code PIN de la caisse. */
    public function canUsePwa(): bool
    {
        return $this !== self::Cashier;
    }

    /** Double authentification obligatoire pour les comptes qui gèrent l'argent et les accès. */
    public function requiresTotp(): bool
    {
        return in_array($this, [self::Admin, self::Manager], true);
    }
}
