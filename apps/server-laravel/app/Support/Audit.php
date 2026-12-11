<?php

namespace App\Support;

use Illuminate\Support\Facades\DB;

final class Audit
{
    public static function record(string $actor, string $action, string $detail = ''): void
    {
        DB::table('audit_logs')->insert([
            'at' => now(),
            'actor' => mb_substr($actor, 0, 60),
            'action' => mb_substr($action, 0, 60),
            'detail' => mb_substr($detail, 0, 500),
        ]);
    }
}
