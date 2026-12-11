<?php

namespace App\Console\Commands;

use App\Models\User;
use App\Services\AuthService;
use Illuminate\Console\Command;

class ResetTotpCommand extends Command
{
    protected $signature = 'fastfood:reset-totp {username : Identifiant du compte}';

    protected $description = "Dépannage : réinitialise la double authentification d'un compte (téléphone perdu). Coupe ses sessions.";

    public function handle(AuthService $auth): int
    {
        $user = User::where('username', mb_strtolower($this->argument('username')))->first();
        if ($user === null) {
            $this->components->error('Compte introuvable.');

            return self::FAILURE;
        }
        $auth->resetTotp($user->id, 'console');
        $this->components->info("2FA réinitialisée pour {$user->username} : il devra la réactiver à sa prochaine connexion.");

        return self::SUCCESS;
    }
}
