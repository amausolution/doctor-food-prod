<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // Instantanés publiés par la caisse (direct, tickets, sessions, stock, achats…) que le gérant lit à distance depuis la PWA.
        Schema::create('remote_snapshots', function (Blueprint $t): void {
            $t->string('key', 120)->primary();
            $t->longText('payload');
            $t->char('hash', 40);
            $t->char('device_id', 32)->nullable();
            $t->dateTime('updated_at');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('remote_snapshots');
    }
};
