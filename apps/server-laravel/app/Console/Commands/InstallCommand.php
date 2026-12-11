<?php

namespace App\Console\Commands;

use App\Models\User;
use App\Services\AuthService;
use App\Support\ApiException;
use Illuminate\Console\Command;

class InstallCommand extends Command
{
    protected $signature = 'fastfood:install {--admin-user= : Identifiant de l\'administrateur} {--admin-name= : Nom affiché} {--admin-pass= : Mot de passe (sinon demandé)}';

    protected $description = 'Installe le serveur : clé, base de données, premier compte administrateur';

    public function handle(AuthService $auth): int
    {
        if (! is_file(base_path('.env')) && is_file(base_path('.env.example'))) {
            copy(base_path('.env.example'), base_path('.env'));
            $this->components->info('.env créé à partir de .env.example : renseignez la base de données puis relancez.');
            if (blank(env('DB_DATABASE'))) {
                return self::FAILURE;
            }
        }
        if (blank(config('app.key'))) {
            $this->call('key:generate', ['--force' => true]);
        }
        $this->call('migrate', ['--force' => true]);

        if (User::query()->exists()) {
            $this->components->error('Déjà installé : des comptes existent. Utilisez « fastfood:create-user » ou « fastfood:reset-totp ».');

            return self::FAILURE;
        }
        $username = (string) ($this->option('admin-user') ?: $this->ask('Identifiant de l\'administrateur'));
        $name = (string) ($this->option('admin-name') ?: $username);
        $password = (string) ($this->option('admin-pass') ?: $this->secret('Mot de passe (12 caractères minimum, lettres et chiffres)'));
        try {
            $auth->createUser($username, $name, 'admin', $password, 'installateur');
        } catch (ApiException $e) {
            $this->components->error($e->getMessage());

            return self::FAILURE;
        }
        $this->components->info("Installé. Administrateur : $username. À la première connexion, activez la double authentification (obligatoire).");
        $this->line('Prochaine étape : php artisan fastfood:check');

        return self::SUCCESS;
    }
}
