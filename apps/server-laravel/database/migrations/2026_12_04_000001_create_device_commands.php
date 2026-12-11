<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // Décisions du gérant prises à distance (PWA en ligne) : la caisse les récupère et les applique chez elle.
        Schema::create('device_commands', function (Blueprint $t): void {
            $t->string('id', 32)->primary();
            $t->string('type', 40);
            $t->text('payload'); // JSON
            $t->string('created_by', 80);
            $t->timestamp('created_at')->nullable();
            $t->timestamp('applied_at')->nullable();
            $t->boolean('ok')->nullable();
            $t->string('message', 300)->nullable();
            $t->index('applied_at');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('device_commands');
    }
};
