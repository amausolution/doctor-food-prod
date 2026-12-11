<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;

class CheckCommand extends Command
{
    protected $signature = 'fastfood:check';

    protected $description = "Vérifie l'hébergement et la configuration avant la mise en service";

    public function handle(): int
    {
        $rows = [];
        $add = function (string $name, bool $ok, string $detail, bool $required = true) use (&$rows): void {
            $rows[] = [$ok ? '✔' : ($required ? '✘' : '⚠'), $name, $detail, $required];
        };
        $add('PHP 8.3 ou plus', version_compare(PHP_VERSION, '8.3.0', '>='), PHP_VERSION);
        foreach (['ctype', 'fileinfo', 'json', 'mbstring', 'openssl', 'PDO', 'tokenizer', 'xml'] as $ext) {
            $add("Extension $ext", extension_loaded($ext), extension_loaded($ext) ? 'ok' : 'manquante');
        }
        $add('Pilote de base (pdo_mysql ou pdo_sqlite)', extension_loaded('pdo_mysql') || extension_loaded('pdo_sqlite'), (extension_loaded('pdo_mysql') ? 'MySQL ' : '').(extension_loaded('pdo_sqlite') ? 'SQLite' : ''));
        $add('Argon2id pour les mots de passe', defined('PASSWORD_ARGON2ID'), defined('PASSWORD_ARGON2ID') ? 'ok' : 'absent : mettre HASH_DRIVER=bcrypt', false);
        $add('APP_KEY définie', filled(config('app.key')), filled(config('app.key')) ? 'ok' : 'lancer php artisan key:generate');
        try {
            DB::connection()->getPdo();
            $add('Connexion à la base', true, DB::connection()->getDriverName());
        } catch (\Throwable $e) {
            $add('Connexion à la base', false, mb_substr($e->getMessage(), 0, 120));
        }
        foreach ([storage_path(), base_path('bootstrap/cache')] as $dir) {
            $add('Écriture : '.basename(dirname($dir)).'/'.basename($dir), is_writable($dir), $dir);
        }
        $prod = app()->environment('production');
        $add('APP_DEBUG désactivé en production', ! ($prod && config('app.debug')), config('app.debug') ? 'ACTIVÉ : à désactiver (APP_DEBUG=false)' : 'ok', true);
        $add('APP_URL en HTTPS', ! $prod || str_starts_with((string) config('app.url'), 'https://'), (string) config('app.url'), false);
        $add('Tâche planifiée (cron)', true, 'à vérifier à la main : * * * * * php artisan schedule:run', false);

        $this->table(['', 'Contrôle', 'Détail'], array_map(fn (array $r) => array_slice($r, 0, 3), $rows));
        $bad = count(array_filter($rows, fn (array $r) => $r[0] === '✘'));
        $bad === 0 ? $this->components->info('Environnement compatible.') : $this->components->error("$bad prérequis manquant(s).");

        return $bad === 0 ? self::SUCCESS : self::FAILURE;
    }
}
