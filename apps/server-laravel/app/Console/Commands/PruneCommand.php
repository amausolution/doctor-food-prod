<?php

namespace App\Console\Commands;

use App\Models\PairingCode;
use App\Models\RefreshToken;
use Illuminate\Console\Command;

class PruneCommand extends Command
{
    protected $signature = 'fastfood:prune';

    protected $description = 'Supprime les jetons de renouvellement et codes d\'appairage expirés depuis plus d\'un jour';

    public function handle(): int
    {
        $limit = now()->subDay();
        $a = RefreshToken::where('expires_at', '<', $limit)->delete();
        $b = PairingCode::where('expires_at', '<', $limit)->delete();
        $this->components->info("Supprimés : $a jeton(s) de renouvellement, $b code(s) d'appairage.");

        return self::SUCCESS;
    }
}
