<?php

namespace App\Providers;

use Illuminate\Support\ServiceProvider;

class AppServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        // API sans état : pas de route « sanctum/csrf-cookie » (réservée aux applications à cookies).
        config(['sanctum.routes' => false]);
    }

    public function boot(): void
    {
        //
    }
}
