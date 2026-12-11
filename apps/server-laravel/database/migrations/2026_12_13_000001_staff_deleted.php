<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('staff', function (Blueprint $t): void {
            // compte supprimé par l'administrateur : la ligne reste (historique des caisses) mais disparaît de l'équipe
            $t->boolean('deleted')->default(false);
        });
    }

    public function down(): void
    {
        Schema::table('staff', fn (Blueprint $t) => $t->dropColumn('deleted'));
    }
};
