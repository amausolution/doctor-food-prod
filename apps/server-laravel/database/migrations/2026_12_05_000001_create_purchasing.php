<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // Achats saisis en ligne par le gérant : le serveur les garde et ajoute les entrées de stock au journal commun des caisses.
        Schema::create('suppliers', function (Blueprint $t): void {
            $t->string('id', 64)->primary();
            $t->string('name', 150);
            $t->string('phone', 40)->nullable();
            $t->string('payment_terms', 20)->default('cash');
            $t->unsignedSmallInteger('lead_days')->default(0);
            $t->boolean('active')->default(true);
            $t->timestamps();
        });
        Schema::create('purchases', function (Blueprint $t): void {
            $t->string('id', 64)->primary();
            $t->string('supplier_id', 64)->nullable();
            $t->string('delivery_note', 200)->nullable();
            $t->string('note', 300)->nullable();
            $t->string('payment_method', 20)->nullable();
            $t->unsignedBigInteger('paid_amount')->nullable();
            $t->unsignedBigInteger('total');
            $t->unsignedSmallInteger('line_count');
            $t->string('created_by', 60);
            $t->dateTime('received_at');
            $t->timestamps();
            $t->index('received_at');
        });
        Schema::create('purchase_lines', function (Blueprint $t): void {
            $t->id();
            $t->string('purchase_id', 64)->index();
            $t->string('item_id', 64);
            $t->unsignedBigInteger('qty');
            $t->unsignedBigInteger('total_cost');
            $t->string('lot', 40)->nullable();
            $t->string('dlc', 10)->nullable();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('purchase_lines');
        Schema::dropIfExists('purchases');
        Schema::dropIfExists('suppliers');
    }
};
