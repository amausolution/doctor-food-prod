<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('devices', function (Blueprint $t): void {
            $t->dateTime('first_sync_at')->nullable();
        });
        Schema::create('device_events', function (Blueprint $t): void {
            $t->char('id', 32)->primary();
            $t->string('kind', 20); // paired | first_sync
            $t->char('device_id', 32)->index();
            $t->string('device_name', 100);
            $t->string('device_kind', 10);
            $t->dateTime('created_at')->index();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('device_events');
        Schema::table('devices', function (Blueprint $t): void {
            $t->dropColumn('first_sync_at');
        });
    }
};
