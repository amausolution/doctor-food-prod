<?php

namespace App\Http\Middleware;

use App\Models\Device;
use App\Support\ApiException;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/** Authentification d'un poste : « Authorization: Device <id>.<clé> ». La clé n'est stockée que hachée et se révoque. */
class DeviceAuth
{
    public function handle(Request $request, Closure $next): Response
    {
        $header = (string) $request->header('Authorization', '');
        $fail = fn () => new ApiException(401, 'DEVICE_UNAUTHENTICATED', 'Poste non authentifié ou révoqué');
        if (stripos($header, 'Device ') !== 0) {
            throw $fail();
        }
        $cred = trim(substr($header, 7));
        $dot = strpos($cred, '.');
        if ($dot === false) {
            throw $fail();
        }
        $id = substr($cred, 0, $dot);
        $secret = substr($cred, $dot + 1);
        $device = preg_match('/^[a-f0-9]{32}$/', $id) === 1 ? Device::find($id) : null;
        if ($device === null || $device->revoked_at !== null || ! hash_equals($device->key_hash, hash('sha256', $secret))) {
            throw $fail();
        }
        if ($device->last_seen_at === null || $device->last_seen_at->diffInSeconds(now(), true) > 60) {
            $device->forceFill(['last_seen_at' => now()])->save();
        }
        $request->attributes->set('device', $device);

        return $next($request);
    }
}
