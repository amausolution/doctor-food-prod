<?php

namespace App\Http\Controllers;

use Illuminate\Http\JsonResponse;

class HealthController extends Controller
{
    public function __invoke(): JsonResponse
    {
        return response()->json(['status' => 'ok', 'time' => now()->utc()->format('Y-m-d\TH:i:s\Z'), 'version' => '0.2.0']);
    }
}
