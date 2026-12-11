<?php

namespace App\Console\Commands;

use App\Services\AuthService;
use App\Support\ApiException;
use Illuminate\Console\Command;

class CreateUserCommand extends Command
{
    protected $signature = 'fastfood:create-user {username} {role : admin, manager, kitchen, accountant ou cashier} {--name=} {--pass= : Mot de passe (sinon demandé)}';

    protected $description = "Crée un compte (dépannage ; l'administrateur peut le faire depuis la PWA)";

    public function handle(AuthService $auth): int
    {
        $password = (string) ($this->option('pass') ?: $this->secret('Mot de passe'));
        try {
            $u = $auth->createUser($this->argument('username'), (string) $this->option('name'), $this->argument('role'), $password, 'console');
        } catch (ApiException $e) {
            $this->components->error($e->getMessage());

            return self::FAILURE;
        }
        $this->components->info("Compte créé : {$u->username} ({$u->role->value}).");

        return self::SUCCESS;
    }
}
