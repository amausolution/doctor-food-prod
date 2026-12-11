<?php

namespace App\Http\Controllers;

use App\Models\Device;
use App\Services\PairingService;
use App\Services\SyncService;
use App\Support\ApiException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\RateLimiter;

class SyncController extends Controller
{
    public function __construct(private readonly SyncService $sync) {}

    public function push(Request $request): JsonResponse
    {
        /** @var Device $device */
        $device = $request->attributes->get('device');
        $cfg = config('fastfood.push');
        $key = 'push:'.$device->id;
        if (RateLimiter::tooManyAttempts($key, $cfg['max_per_device'])) {
            throw new ApiException(429, 'TOO_MANY_REQUESTS', 'Trop de requêtes', ['Retry-After' => (string) RateLimiter::availableIn($key)]);
        }
        RateLimiter::hit($key, $cfg['window']);
        $ops = $this->body($request)['ops'] ?? null;
        if (! is_array($ops) || ! array_is_list($ops)) {
            throw new ApiException(400, 'INVALID_BODY', '« ops » doit être une liste');
        }

        return response()->json($this->sync->push($device->id, $ops));
    }

    public function pull(Request $request): JsonResponse
    {
        /** @var Device $device */
        $device = $request->attributes->get('device');
        $cursor = ctype_digit((string) $request->query('cursor', '0')) ? (int) $request->query('cursor', '0') : 0;
        $limit = ctype_digit((string) $request->query('limit', '200')) ? (int) $request->query('limit', '200') : 200;

        $out = $this->sync->pull($device->id, $cursor, $limit);
        // fin du premier chargement : le gérant est prévenu une seule fois
        if ($out['hasMore'] === false && $device->first_sync_at === null && Device::where('id', $device->id)->whereNull('first_sync_at')->update(['first_sync_at' => now()]) === 1) {
            PairingService::event('first_sync', $device);
        }

        return response()->json($out);
    }
}
