<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('kitchen_links', function (Blueprint $t): void {
            $t->char('id', 32)->primary();
            $t->char('user_id', 32)->index();
            $t->string('label', 80);
            $t->char('token_hash', 64);
            $t->string('created_by', 64);
            $t->dateTime('last_used_at')->nullable();
            $t->dateTime('revoked_at')->nullable();
            $t->timestamps();
            $t->foreign('user_id')->references('id')->on('users')->cascadeOnDelete();
        });
        Schema::table('refresh_tokens', function (Blueprint $t): void {
            $t->char('kitchen_link_id', 32)->nullable()->index();
        });
    }

    public function down(): void
    {
        Schema::table('refresh_tokens', fn (Blueprint $t) => $t->dropColumn('kitchen_link_id'));
        Schema::dropIfExists('kitchen_links');
    }
};
