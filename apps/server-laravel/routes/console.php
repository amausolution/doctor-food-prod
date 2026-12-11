<?php

use Illuminate\Support\Facades\Schedule;

// Tâche planifiée Infomaniak : « php artisan schedule:run » chaque minute (cron). Voir README.
Schedule::command('fastfood:prune')->daily();
Schedule::command('sanctum:prune-expired --hours=24')->daily();
