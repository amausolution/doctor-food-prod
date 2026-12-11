<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // Notifications : chaque gérant ou admin vide ou supprime les siennes sans toucher à celles des autres.
        Schema::create('notification_prefs', function (Blueprint $t): void {
            $t->string('user_id', 64)->primary();
            $t->string('cleared_at', 30)->nullable();
            $t->text('dismissed')->nullable();
            $t->timestamps();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('notification_prefs');
    }
};
