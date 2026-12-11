<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('users', function (Blueprint $t): void {
            $t->char('id', 32)->primary();
            $t->string('username', 100)->unique();
            $t->string('display_name', 150);
            $t->string('role', 20);
            $t->string('password');
            $t->text('totp_secret')->nullable();
            $t->boolean('totp_enabled')->default(false);
            $t->unsignedBigInteger('totp_last_step')->default(0);
            $t->boolean('active')->default(true);
            $t->timestamps();
        });

        Schema::create('refresh_tokens', function (Blueprint $t): void {
            $t->char('id', 32)->primary();
            $t->char('user_id', 32);
            $t->char('family_id', 32)->index();
            $t->char('token_hash', 64);
            $t->dateTime('expires_at');
            $t->dateTime('used_at')->nullable();
            $t->dateTime('revoked_at')->nullable();
            $t->timestamps();
            $t->foreign('user_id')->references('id')->on('users')->cascadeOnDelete();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('refresh_tokens');
        Schema::dropIfExists('users');
    }
};
