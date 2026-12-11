<?php

namespace App\Http\Controllers;

use App\Models\Device;
use App\Support\ApiException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/**
 * Suivi à distance : la caisse PUBLIE des instantanés (JSON), le gérant (PWA, connecté avec 2FA) les LIT.
 * Lecture seule : aucune action sur la caisse ne passe par ici.
 */
class RemoteController extends Controller
{
    private const KEY = '/^[A-Za-z0-9:_.\-]{1,120}$/';

    /** Poste : envoie les instantanés modifiés et retire ceux qui n'existent plus. */
    public function publish(Request $request): JsonResponse
    {
        /** @var Device $device */
        $device = $request->attributes->get('device');
        $b = $this->body($request);
        $items = $b['items'] ?? [];
        $remove = $b['remove'] ?? [];
        if (! is_array($items) || ($items !== [] && array_is_list($items)) || ! is_array($remove) || ! array_is_list($remove)) {
            throw new ApiException(400, 'INVALID_BODY', '« items » (objet) et « remove » (liste) attendus');
        }
        if (count($items) > 400 || count($remove) > 1000) {
            throw new ApiException(400, 'TOO_MANY_ITEMS', 'Trop d\'instantanés dans un envoi');
        }
        $now = now();
        $stored = 0;
        DB::transaction(function () use ($items, $remove, $device, $now, &$stored): void {
            foreach ($items as $key => $item) {
                if (! is_string($key) || preg_match(self::KEY, $key) !== 1 || ! is_array($item) || ! array_key_exists('data', $item)) {
                    throw new ApiException(400, 'INVALID_ITEM', 'Instantané invalide : '.(is_string($key) ? $key : '?'));
                }
                $json = json_encode($item['data'], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
                if ($json === false || strlen($json) > 3 * 1024 * 1024) {
                    throw new ApiException(413, 'ITEM_TOO_LARGE', 'Instantané trop volumineux : '.$key);
                }
                DB::table('remote_snapshots')->upsert(
                    [['key' => $key, 'payload' => $json, 'hash' => sha1($json), 'device_id' => $device->id, 'updated_at' => $now]],
                    ['key'],
                    ['payload', 'hash', 'device_id', 'updated_at'],
                );
                $stored++;
            }
            foreach ($remove as $key) {
                if (is_string($key) && preg_match(self::KEY, $key) === 1) {
                    DB::table('remote_snapshots')->where('key', $key)->delete();
                }
            }
        });

        return response()->json(['stored' => $stored, 'serverTime' => $now->getTimestampMs()]);
    }

    /** Gérant : un instantané. Avec « ?h=<empreinte> » connue, répond « unchanged » sans renvoyer les données. */
    public function show(Request $request, string $key): JsonResponse
    {
        if ($request->user()?->role === \App\Enums\Role::Kitchen && ! in_array($key, ['kitchen', 'kitchen-outages', 'kitchen-ingredients'], true)) {
            throw new ApiException(403, 'FORBIDDEN', 'Droits insuffisants'); // la cuisine ne voit que son écran
        }
        if (preg_match(self::KEY, $key) !== 1) {
            throw new ApiException(404, 'NO_SNAPSHOT', 'Instantané inconnu');
        }
        $row = DB::table('remote_snapshots')->where('key', $key)->first();
        if ($row === null) {
            // Pas une erreur : la caisse n'a simplement rien publié pour l'instant (200, sinon le navigateur affiche des erreurs rouges à chaque rafraîchissement)
            return response()->json(['empty' => true]);
        }
        $updated = \Illuminate\Support\Carbon::parse($row->updated_at, 'UTC')->utc()->format('c');
        if ($request->query('h') === $row->hash) {
            return response()->json(['unchanged' => true, 'hash' => $row->hash, 'updatedAt' => $updated]);
        }

        return response()->json(['hash' => $row->hash, 'updatedAt' => $updated, 'data' => json_decode($row->payload, true)]);
    }

    /** Gérant : arrivées récentes d'appareils (appairage, première synchronisation). */
    public function deviceEvents(): JsonResponse
    {
        $rows = DB::table('device_events')->where('created_at', '>=', now()->subDays(30))->orderByDesc('created_at')->limit(50)->get();

        return response()->json(['events' => $rows->map(fn ($r) => [
            'id' => $r->id, 'kind' => $r->kind, 'device' => $r->device_name, 'deviceKind' => $r->device_kind,
            'at' => \Illuminate\Support\Carbon::parse($r->created_at, 'UTC')->utc()->format('c'),
        ])->all()]);
    }

    /** Gérant : la caisse est-elle en ligne ? (dernier envoi, postes vus récemment). */
    public function status(): JsonResponse
    {
        $last = DB::table('remote_snapshots')->max('updated_at');
        $devices = Device::whereNull('revoked_at')->orderBy('created_at')->get()->map(fn (Device $d) => [
            'name' => $d->name, 'kind' => $d->kind, 'lastSeenAt' => $d->last_seen_at?->utc()->format('c'),
        ]);

        return response()->json([
            'serverTime' => now()->getTimestampMs(),
            'lastPublishAt' => $last === null ? null : \Illuminate\Support\Carbon::parse($last, 'UTC')->utc()->format('c'),
            'devices' => $devices,
        ]);
    }
}
