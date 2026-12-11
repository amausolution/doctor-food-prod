<?php

namespace App\Http\Controllers;

use App\Models\Device;
use App\Support\ApiException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Storage;
use Symfony\Component\HttpFoundation\Response;

/**
 * Copies de sécurité complètes de la base d'un poste (fichier gzip), conservées hors du PC.
 * Si le PC est perdu, un nouveau poste appairé télécharge la plus récente et repart de là.
 */
class BackupController extends Controller
{
    private function dir(string $deviceId): string
    {
        return 'backups/'.$deviceId;
    }

    public function store(Request $request): JsonResponse
    {
        /** @var Device $device */
        $device = $request->attributes->get('device');
        $raw = $request->getContent();
        // gzip, ou fichier chiffré par la caisse (« FFENC1 » : le serveur ne peut pas le lire, il le garde tel quel)
        $encrypted = str_starts_with($raw, 'FFENC1');
        if (strlen($raw) < 20 || (! $encrypted && substr($raw, 0, 2) !== "\x1f\x8b")) {
            throw new ApiException(400, 'INVALID_BACKUP', 'Fichier gzip attendu');
        }
        $sum = hash('sha256', $raw);
        $claimed = strtolower((string) $request->header('X-Sha256', ''));
        if ($claimed !== '' && ! hash_equals($sum, $claimed)) {
            throw new ApiException(400, 'CHECKSUM_MISMATCH', 'Empreinte incorrecte : envoi corrompu, à recommencer');
        }
        $name = now()->utc()->format('Ymd-His').'-'.substr($sum, 0, 8).($encrypted ? '.sqlite.enc' : '.sqlite.gz');
        $disk = Storage::disk('local');
        $disk->put($this->dir($device->id).'/'.$name, $raw);
        $files = collect($disk->files($this->dir($device->id)))->sort()->values();
        $keep = (int) config('fastfood.backup_keep');
        foreach ($files->slice(0, max(0, $files->count() - $keep)) as $old) {
            $disk->delete($old);
        }

        return response()->json(['name' => $name, 'bytes' => strlen($raw), 'sha256' => $sum], 201);
    }

    public function index(Request $request): JsonResponse
    {
        /** @var Device $device */
        $device = $request->attributes->get('device');
        $disk = Storage::disk('local');
        $list = collect($disk->files($this->dir($device->id)))->sortDesc()->values()->map(fn ($f) => ['name' => basename($f), 'bytes' => $disk->size($f)]);

        return response()->json(['backups' => $list]);
    }

    /**
     * Premier lancement d'un nouveau poste : ce que le serveur sait déjà (réglages de l'établissement publiés par la caisse,
     * existence d'une sauvegarde). Le poste ne peut s'installer qu'après avoir lu ceci.
     */
    public function config(): JsonResponse
    {
        $disk = Storage::disk('local');
        $hasBackup = false;
        foreach ($disk->directories('backups') as $dir) {
            if ($disk->files($dir) !== []) {
                $hasBackup = true;
                break;
            }
        }
        $central = \Illuminate\Support\Facades\DB::table('server_settings')->where('id', 1)->first();
        $snap = \Illuminate\Support\Facades\DB::table('remote_snapshots')->where('key', 'settings')->first();
        // la configuration saisie par le gérant sur le serveur prime ; à défaut, les réglages publiés par une caisse existante
        $settings = $central !== null ? json_decode($central->payload, true) : ($snap === null ? null : (json_decode($snap->payload, true)['settings'] ?? null));
        $users = \Illuminate\Support\Facades\DB::table('staff')->get()->map(fn ($r) => [
            'id' => $r->id, 'name' => $r->display_name, 'role' => $r->role, 'pinHash' => $r->pin_hash, 'access' => json_decode($r->access, true), 'active' => (bool) $r->active, 'deleted' => (bool) $r->deleted,
            'updatedAt' => \Illuminate\Support\Carbon::parse($r->updated_at, 'UTC')->utc()->format('Y-m-d\TH:i:s.v\Z'),
        ]);

        return response()->json([
            'hasBackup' => $hasBackup,
            'config' => $settings === null ? null : ['settings' => $settings],
            'configVersion' => $central->version ?? 0,
            'configUpdatedAt' => $central?->updated_at === null ? null : \Illuminate\Support\Carbon::parse($central->updated_at, 'UTC')->utc()->format('Y-m-d\TH:i:s.v\Z'),
            'users' => $users,
        ]);
    }

    /** Plus récente copie de tous les postes (un nouveau PC n'a pas encore de copie à lui). */
    public function latest(Request $request): Response
    {
        $disk = Storage::disk('local');
        $best = null;
        foreach ($disk->directories('backups') as $dir) {
            foreach ($disk->files($dir) as $f) {
                if ($best === null || basename($f) > basename($best)) {
                    $best = $f;
                }
            }
        }
        if ($best === null) {
            throw new ApiException(404, 'NO_BACKUP', 'Aucune sauvegarde');
        }

        return response($disk->get($best), 200, ['Content-Type' => 'application/octet-stream', 'X-Backup-Name' => basename($best), 'X-Sha256' => hash('sha256', $disk->get($best))]);
    }
}
