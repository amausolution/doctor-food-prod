<?php

namespace App\Services;

use App\Support\ApiException;
use Illuminate\Contracts\Cache\LockTimeoutException;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;

/**
 * Synchronisation par requêtes HTTP courtes : envoi idempotent (clé d'idempotence unique en base)
 * et lecture différentielle par curseur. Aucune règle métier ici : le serveur relaie et sauvegarde.
 */
class SyncService
{
    public const OP_TYPES = [
        'cash_event', 'stock_event', 'stock_item', 'catalog_item', 'catalog_category', 'recipe', 'payment.reconciled', 'payment.disputed',
    ];

    /**
     * @param  list<mixed>  $ops
     * @return array{serverTime:int,results:list<array<string,string>>}
     */
    public function push(string $deviceId, array $ops): array
    {
        $max = (int) config('fastfood.max_push_ops');
        if (count($ops) > $max) {
            throw new ApiException(413, 'BATCH_TOO_LARGE', "Lot limité à $max opérations");
        }
        $results = [];
        // Sous MySQL, le numéro de séquence (seq) est attribué à l'insertion, pas à la validation : deux envois simultanés
        // pourraient valider leurs lots dans le désordre, et un poste qui lit entre les deux sauterait des opérations
        // pour toujours (son curseur dépasserait des numéros pas encore visibles). Un verrou sérialise donc les envois.
        // Le poste réessaie plus tard, sans risque : les opérations sont idempotentes.
        $lock = Cache::lock('fastfood:sync-push', 30);
        try {
            $lock->block((int) config('fastfood.push.lock_wait', 5));
        } catch (LockTimeoutException) {
            throw new ApiException(503, 'BUSY', 'Serveur occupé, réessayez', ['Retry-After' => '2']);
        }
        try {
            DB::transaction(function () use ($deviceId, $ops, &$results): void {
                foreach ($ops as $op) {
                    $results[] = $this->one($deviceId, $op);
                }
            });
        } finally {
            $lock->release();
        }

        return ['serverTime' => now()->getTimestampMs(), 'results' => $results];
    }

    /** @return array<string,string> */
    private function one(string $deviceId, mixed $op): array
    {
        if (! is_array($op)) {
            return ['idempotencyKey' => '', 'status' => 'rejected', 'error' => 'OPERATION_INVALID'];
        }
        $key = is_string($op['idempotencyKey'] ?? null) ? $op['idempotencyKey'] : '';
        $reject = static fn (string $why): array => ['idempotencyKey' => $key, 'status' => 'rejected', 'error' => $why];
        if ($key === '' || strlen($key) > 190) {
            return $reject('IDEMPOTENCY_KEY_INVALID');
        }
        $type = $op['opType'] ?? null;
        if (! is_string($type) || ! in_array($type, self::OP_TYPES, true)) {
            return $reject('UNKNOWN_OP_TYPE');
        }
        $entity = $op['entity'] ?? null;
        $entityId = $op['entityId'] ?? null;
        if (! is_string($entity) || $entity === '' || strlen($entity) > 60 || ! is_string($entityId) || $entityId === '' || strlen($entityId) > 120) {
            return $reject('ENTITY_INVALID');
        }
        $payload = $op['payload'] ?? null;
        if (! is_string($payload) || strlen($payload) > (int) config('fastfood.max_payload_bytes') || (json_decode($payload) === null && $payload !== 'null')) {
            return $reject('PAYLOAD_INVALID');
        }
        $hlc = $op['hlc'] ?? null;
        if ($hlc !== null && (! is_string($hlc) || preg_match('/^\d{15}-\d{5}-.{1,60}$/', $hlc) !== 1)) {
            return $reject('HLC_INVALID');
        }
        $created = is_string($op['createdAt'] ?? null) ? substr($op['createdAt'], 0, 40) : '';
        if ($created === '') {
            return $reject('CREATED_AT_INVALID');
        }
        try {
            DB::table('sync_ops')->insert([
                'idempotency_key' => $key,
                'origin_device' => $deviceId,
                'op_type' => $type,
                'entity' => $entity,
                'entity_id' => $entityId,
                'payload' => $payload,
                'hlc' => $hlc,
                'created_at_client' => $created,
                'received_at' => now(),
            ]);
        } catch (UniqueConstraintViolationException) {
            return ['idempotencyKey' => $key, 'status' => 'duplicate'];
        }

        return ['idempotencyKey' => $key, 'status' => 'accepted'];
    }

    /** @return array{serverTime:int,ops:list<array<string,mixed>>,nextCursor:int,hasMore:bool,latestSeq:int} */
    public function pull(string $deviceId, int $cursor, int $limit): array
    {
        $limit = max(1, min(500, $limit));
        $rows = DB::table('sync_ops')->where('seq', '>', $cursor)->orderBy('seq')->limit($limit)->get();
        $next = $cursor;
        $ops = [];
        foreach ($rows as $r) {
            $next = (int) $r->seq;
            if ($r->origin_device === $deviceId) {
                continue; // le poste connaît ses propres opérations ; le curseur avance quand même
            }
            $ops[] = [
                'idempotencyKey' => $r->idempotency_key,
                'opType' => $r->op_type,
                'entity' => $r->entity,
                'entityId' => $r->entity_id,
                'payload' => $r->payload,
                'hlc' => $r->hlc,
                'createdAt' => $r->created_at_client,
                'serverSeq' => (int) $r->seq,
                'originDevice' => $r->origin_device,
            ];
        }
        $hasMore = DB::table('sync_ops')->where('seq', '>', $next)->exists();

        // dernier numéro du journal : sert à la barre de progression du premier chargement d'une caisse
        return ['serverTime' => now()->getTimestampMs(), 'ops' => $ops, 'nextCursor' => $next, 'hasMore' => $hasMore, 'latestSeq' => (int) DB::table('sync_ops')->max('seq')];
    }

    /** @return array<string,mixed> */
    public function overview(): array
    {
        return [
            'total' => DB::table('sync_ops')->count(),
            'byDevice' => DB::table('sync_ops')->select('origin_device', DB::raw('COUNT(*) as n'), DB::raw('MAX(seq) as last_seq'))->groupBy('origin_device')->get(),
        ];
    }
}
