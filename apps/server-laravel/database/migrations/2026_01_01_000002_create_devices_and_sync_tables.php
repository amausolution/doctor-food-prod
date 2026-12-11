<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('devices', function (Blueprint $t): void {
            $t->char('id', 32)->primary();
            $t->string('name', 100);
            $t->string('kind', 10); // pos | kds | manager
            $t->char('key_hash', 64); // la clé n'est jamais stockée en clair
            $t->dateTime('revoked_at')->nullable();
            $t->dateTime('last_seen_at')->nullable();
            $t->timestamps();
        });

        Schema::create('pairing_codes', function (Blueprint $t): void {
            $t->char('code_hash', 64)->primary();
            $t->string('kind', 10);
            $t->char('created_by', 32);
            $t->dateTime('expires_at');
            $t->dateTime('used_at')->nullable();
            $t->timestamps();
        });

        Schema::create('sync_ops', function (Blueprint $t): void {
            $t->id('seq');
            $t->string('idempotency_key', 190)->unique();
            $t->char('origin_device', 32);
            $t->string('op_type', 40);
            $t->string('entity', 60);
            $t->string('entity_id', 120);
            $t->mediumText('payload');
            $t->string('hlc', 80)->nullable();
            $t->string('created_at_client', 40);
            $t->dateTime('received_at');
            $t->index(['origin_device', 'seq']);
        });

        Schema::create('audit_logs', function (Blueprint $t): void {
            $t->id();
            $t->dateTime('at');
            $t->string('actor', 60);
            $t->string('action', 60);
            $t->string('detail', 500)->default('');
        });
    }

    public function down(): void
    {
        foreach (['audit_logs', 'sync_ops', 'pairing_codes', 'devices'] as $table) {
            Schema::dropIfExists($table);
        }
    }
};
