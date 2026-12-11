<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // Comptes du personnel (PIN) : créés par le gérant sur le serveur, récupérés par les postes caisse.
        Schema::create('staff', function (Blueprint $t): void {
            $t->string('id', 64)->primary();
            $t->string('display_name', 150);
            $t->string('role', 20);
            $t->text('pin_hash');
            $t->text('access'); // JSON : ["desktop","pwa"]
            $t->boolean('active')->default(true);
            $t->timestamps();
        });
        // Configuration de l'établissement (une seule ligne) ; « version » monte à chaque enregistrement.
        Schema::create('server_settings', function (Blueprint $t): void {
            $t->unsignedTinyInteger('id')->primary();
            $t->longText('payload');
            $t->unsignedInteger('version')->default(1);
            $t->timestamp('updated_at')->nullable();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('server_settings');
        Schema::dropIfExists('staff');
    }
};
