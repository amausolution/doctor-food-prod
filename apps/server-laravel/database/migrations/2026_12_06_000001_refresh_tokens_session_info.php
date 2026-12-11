<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('refresh_tokens', function (Blueprint $t): void {
            $t->string('ip', 64)->nullable();
            $t->string('user_agent', 200)->nullable();
            $t->dateTime('session_started_at')->nullable();
            $t->string('revoke_reason', 20)->nullable();
        });
    }

    public function down(): void
    {
        Schema::table('refresh_tokens', function (Blueprint $t): void {
            $t->dropColumn(['ip', 'user_agent', 'session_started_at', 'revoke_reason']);
        });
    }
};
