<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // Comptes fournisseurs saisis en ligne : acomptes (avance avant livraison) et paiements.
        Schema::create('supplier_payments', function (Blueprint $t): void {
            $t->string('id', 64)->primary();
            $t->string('supplier_id', 64)->index();
            $t->string('kind', 10); // advance | payment
            $t->unsignedBigInteger('amount');
            $t->string('method', 20); // cash | wave | orange_money
            $t->string('reference', 80)->nullable();
            $t->string('note', 300)->nullable();
            $t->string('created_by', 60);
            $t->dateTime('paid_at');
            $t->timestamps();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('supplier_payments');
    }
};
