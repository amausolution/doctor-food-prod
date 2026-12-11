<?php

namespace App\Console\Commands;

use App\Models\User;
use App\Services\PairingService;
use App\Support\ApiException;
use Illuminate\Console\Command;

class PairingCodeCommand extends Command
{
    protected $signature = 'fastfood:pairing-code {kind=pos : pos, kds, manager…}';

    protected $description = 'Génère un code d\'appairage (8 caractères, valable 15 min, usage unique) pour relier une caisse ou restaurer un nouveau PC.';

    public function handle(PairingService $pairing): int
    {
        $admin = User::where('role', 'admin')->orderBy('created_at')->first();
        if ($admin === null) {
            $this->components->error('Aucun administrateur : lancez d\'abord fastfood:install.');

            return self::FAILURE;
        }
        try {
            $r = $pairing->createCode((string) $this->argument('kind'), $admin->id);
        } catch (ApiException $e) {
            $this->components->error($e->getMessage());

            return self::FAILURE;
        }
        $this->line($r['code']);
        $this->components->info("Valable jusqu'à {$r['expiresAt']} — usage unique.");

        return self::SUCCESS;
    }
}
