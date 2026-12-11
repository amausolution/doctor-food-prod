<?php

namespace App\Services;

use App\Models\Device;
use App\Models\PairingCode;
use App\Support\ApiException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\RateLimiter;

/** Appairage des postes : code à usage unique → clé d'appareil révocable (stockée hachée). */
class PairingService
{
    public const KINDS = ['pos', 'kds', 'manager'];

    private const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sans O/0/I/1/L

    /** @return array{code:string,kind:string,expiresAt:string} */
    public function createCode(string $kind, string $adminId): array
    {
        if (! in_array($kind, self::KINDS, true)) {
            throw new ApiException(422, 'INVALID_KIND', 'Type de poste inconnu');
        }
        $code = '';
        for ($i = 0; $i < 8; $i++) {
            $code .= self::ALPHABET[random_int(0, strlen(self::ALPHABET) - 1)];
        }
        $expires = now()->addSeconds((int) config('fastfood.pairing.code_ttl'));
        PairingCode::create(['code_hash' => hash('sha256', $code), 'kind' => $kind, 'created_by' => $adminId, 'expires_at' => $expires]);

        return ['code' => $code, 'kind' => $kind, 'expiresAt' => $expires->utc()->format('c')];
    }

    /** @return array{deviceId:string,deviceKey:string,kind:string} */
    public function pair(string $code, string $name, string $ip): array
    {
        $cfg = config('fastfood.pairing');
        $key = 'pair:ip:'.$ip;
        if (RateLimiter::tooManyAttempts($key, $cfg['max_per_ip'])) {
            throw new ApiException(429, 'TOO_MANY_ATTEMPTS', 'Trop de tentatives', ['Retry-After' => (string) RateLimiter::availableIn($key)]);
        }
        $code = strtoupper(preg_replace('/[\s-]/', '', $code) ?? '');
        $row = PairingCode::find(hash('sha256', $code));
        if ($row === null || $row->used_at !== null || $row->expires_at->isPast()) {
            RateLimiter::hit($key, $cfg['window']);
            throw new ApiException(403, 'INVALID_PAIRING_CODE', "Code d'appairage invalide ou expiré");
        }
        // Consommation atomique : un code ne sert qu'une fois, même avec deux requêtes simultanées.
        if (PairingCode::where('code_hash', $row->code_hash)->whereNull('used_at')->update(['used_at' => now()]) !== 1) {
            throw new ApiException(403, 'INVALID_PAIRING_CODE', "Code d'appairage invalide ou expiré");
        }
        $secret = rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
        $device = Device::create([
            'name' => trim($name) === '' ? 'Poste' : mb_substr(trim($name), 0, 100),
            'kind' => $row->kind,
            'key_hash' => hash('sha256', $secret),
        ]);

        self::event('paired', $device);

        return ['deviceId' => $device->id, 'deviceKey' => $secret, 'kind' => $row->kind];
    }

    /** Journal des arrivées d'appareils, montré au gérant dans ses notifications. */
    public static function event(string $kind, Device $device): void
    {
        DB::table('device_events')->insert(['id' => bin2hex(random_bytes(16)), 'kind' => $kind, 'device_id' => $device->id, 'device_name' => $device->name, 'device_kind' => $device->kind, 'created_at' => now()]);
    }

    public function revoke(string $deviceId): void
    {
        if (Device::where('id', $deviceId)->whereNull('revoked_at')->update(['revoked_at' => now()]) !== 1) {
            throw new ApiException(404, 'DEVICE_NOT_FOUND', 'Poste introuvable ou déjà révoqué');
        }
    }
}
