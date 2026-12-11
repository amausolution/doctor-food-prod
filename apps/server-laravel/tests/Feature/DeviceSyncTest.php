<?php

namespace Tests\Feature;

use Illuminate\Support\Facades\DB;
use Tests\TestCase;

class DeviceSyncTest extends TestCase
{
    public function test_pairing_code_is_single_use_and_expires(): void
    {
        $admin = $this->adminHeaders();
        $code = $this->postJson('/admin/devices/pairing-code', ['kind' => 'kds'], $admin)->assertCreated()->json('code');
        $this->assertMatchesRegularExpression('/^[A-HJKMNP-Z2-9]{8}$/', $code);
        $messy = strtolower(substr($code, 0, 4).'-'.substr($code, 4));
        $this->postJson('/devices/pair', ['code' => $messy, 'name' => 'Tablette cuisine'])->assertCreated()->assertJsonPath('kind', 'kds');
        $this->postJson('/devices/pair', ['code' => $code, 'name' => 'Pirate'])->assertStatus(403)->assertJsonPath('error.code', 'INVALID_PAIRING_CODE');
        $this->postJson('/admin/devices/pairing-code', ['kind' => 'frigo'], $admin)->assertStatus(422)->assertJsonPath('error.code', 'INVALID_KIND');
        $code2 = $this->postJson('/admin/devices/pairing-code', ['kind' => 'pos'], $admin)->json('code');
        $this->travelTo(now()->addSeconds(901));
        $this->postJson('/devices/pair', ['code' => $code2, 'name' => 'Tard'])->assertStatus(403);
    }

    public function test_pairing_guesses_are_rate_limited(): void
    {
        for ($i = 0; $i < 10; $i++) {
            $this->ip('9.9.9.9')->postJson('/devices/pair', ['code' => 'AAAAAAAA', 'name' => 'x'])->assertStatus(403);
        }
        $this->ip('9.9.9.9')->postJson('/devices/pair', ['code' => 'AAAAAAAA', 'name' => 'x'])->assertStatus(429);
    }

    public function test_push_accepts_dedupes_and_rejects_invalid_operations_without_blocking_the_batch(): void
    {
        $d = $this->pairedDevice();
        $r = $this->postJson('/sync/push', ['ops' => [
            $this->op('k1'), $this->op('k2'), $this->op('k1'),
            $this->op('k3', 'inconnu'), $this->op('', 'stock_event'), $this->op('k4', 'stock_event', 'pas du json'), $this->op('k5', 'stock_event', '{"v":1}', 'hlc-invalide'),
            ['idempotencyKey' => 'k6'], 'texte',
        ]], $d['headers'])->assertOk();
        $statuses = array_map(fn ($x) => $x['status'].($x['error'] ?? ''), $r->json('results'));
        $this->assertSame(['accepted', 'accepted', 'duplicate', 'rejectedUNKNOWN_OP_TYPE', 'rejectedIDEMPOTENCY_KEY_INVALID', 'rejectedPAYLOAD_INVALID', 'rejectedHLC_INVALID', 'rejectedUNKNOWN_OP_TYPE', 'rejectedOPERATION_INVALID'], $statuses);
        $this->assertSame(2, DB::table('sync_ops')->count());
        $this->assertSame(now()->getTimestampMs(), $r->json('serverTime'));
    }

    public function test_batch_over_500_and_oversized_payload_are_refused(): void
    {
        $d = $this->pairedDevice();
        $ops = [];
        for ($i = 0; $i < 501; $i++) {
            $ops[] = $this->op("k$i");
        }
        $this->postJson('/sync/push', ['ops' => $ops], $d['headers'])->assertStatus(413)->assertJsonPath('error.code', 'BATCH_TOO_LARGE');
        $this->assertSame(0, DB::table('sync_ops')->count());
        $this->postJson('/sync/push', ['ops' => 'x'], $d['headers'])->assertStatus(400)->assertJsonPath('error.code', 'INVALID_BODY');
        $big = $this->postJson('/sync/push', ['ops' => [$this->op('big', 'stock_event', json_encode(['x' => str_repeat('a', 300000)]))]], $d['headers']);
        $this->assertSame('PAYLOAD_INVALID', $big->json('results.0.error'));
    }

    public function test_pull_reads_by_cursor_skips_own_operations_but_advances_the_cursor(): void
    {
        $a = $this->pairedDevice('pos');
        $code = $this->postJson('/admin/devices/pairing-code', ['kind' => 'kds'], $a['admin'])->json('code');
        $p = $this->postJson('/devices/pair', ['code' => $code, 'name' => 'Cuisine'])->json();
        $B = ['Authorization' => 'Device '.$p['deviceId'].'.'.$p['deviceKey']];
        $this->postJson('/sync/push', ['ops' => [$this->op('a1'), $this->op('a2')]], $a['headers']);
        $this->postJson('/sync/push', ['ops' => [$this->op('b1')]], $B);
        $this->postJson('/sync/push', ['ops' => [$this->op('a3')]], $a['headers']);

        // Les numéros de séquence ne sont pas forcément 1,2,3… (MySQL ne les réutilise pas après une annulation) : on raisonne en relatif.
        $base = (int) DB::table('sync_ops')->min('seq') - 1;
        $pa = $this->getJson("/sync/pull?cursor=$base&limit=10", $a['headers'])->assertOk();
        $this->assertSame(['b1'], array_column($pa->json('ops'), 'idempotencyKey'));
        $this->assertSame($base + 4, $pa->json('nextCursor'));
        $this->assertFalse($pa->json('hasMore'));

        $pb = $this->getJson("/sync/pull?cursor=$base&limit=2", $B)->assertOk();
        $this->assertSame(['a1', 'a2'], array_column($pb->json('ops'), 'idempotencyKey'));
        $this->assertSame([$base + 2, true], [$pb->json('nextCursor'), $pb->json('hasMore')]);
        $this->assertSame(['a3'], array_column($this->getJson('/sync/pull?cursor='.($base + 2).'&limit=2', $B)->json('ops'), 'idempotencyKey'));
        foreach (['hlc', 'originDevice', 'serverSeq', 'payload', 'idempotencyKey', 'opType', 'entity', 'entityId', 'createdAt'] as $field) {
            $this->assertArrayHasKey($field, $pb->json('ops.0'));
        }
        // page composée uniquement de ses propres opérations : liste vide, le curseur avance, il reste des données
        $only = $this->getJson("/sync/pull?cursor=$base&limit=2", $a['headers']);
        $this->assertSame([[], $base + 2, true], [$only->json('ops'), $only->json('nextCursor'), $only->json('hasMore')]);
    }

    public function test_concurrent_pushes_are_serialized_so_no_operation_can_be_skipped(): void
    {
        $d = $this->pairedDevice();
        config(['fastfood.push.lock_wait' => 0]);
        $held = \Illuminate\Support\Facades\Cache::lock('fastfood:sync-push', 30);
        $this->assertTrue($held->get()); // un autre envoi est en cours
        $this->postJson('/sync/push', ['ops' => [$this->op('c1')]], $d['headers'])->assertStatus(503)->assertJsonPath('error.code', 'BUSY')->assertHeader('Retry-After', '2');
        $this->assertSame(0, DB::table('sync_ops')->count());
        $held->release();
        $this->postJson('/sync/push', ['ops' => [$this->op('c1')]], $d['headers'])->assertOk()->assertJsonPath('results.0.status', 'accepted');
        // le verrou est bien libéré après un envoi, y compris un envoi qui échoue
        $this->postJson('/sync/push', ['ops' => 'x'], $d['headers'])->assertStatus(400);
        $this->postJson('/sync/push', ['ops' => [$this->op('c2')]], $d['headers'])->assertOk();
    }

    public function test_revoked_or_unknown_device_is_refused_immediately(): void
    {
        $d = $this->pairedDevice();
        $this->postJson('/sync/push', ['ops' => [$this->op('x1')]], $d['headers'])->assertOk();
        $this->postJson('/admin/devices/'.$d['id'].'/revoke', [], $d['admin'])->assertOk();
        $this->postJson('/sync/push', ['ops' => [$this->op('x2')]], $d['headers'])->assertStatus(401)->assertJsonPath('error.code', 'DEVICE_UNAUTHENTICATED');
        $this->getJson('/sync/pull', $d['headers'])->assertStatus(401);
        $this->postJson('/admin/devices/'.$d['id'].'/revoke', [], $d['admin'])->assertStatus(404);
        $this->postJson('/sync/push', ['ops' => []], ['Authorization' => 'Device '.bin2hex(random_bytes(16)).'.clef'])->assertStatus(401);
        $this->postJson('/sync/push', ['ops' => []])->assertStatus(401);
        $this->postJson('/sync/push', ['ops' => []], ['Authorization' => 'Bearer x'])->assertStatus(401); // un jeton PWA ne remplace pas une clé de poste
    }

    public function test_existing_device_with_a_wrong_key_is_refused(): void
    {
        $d = $this->pairedDevice();
        [$id, $key] = explode('.', substr($d['headers']['Authorization'], 7), 2);
        $this->postJson('/sync/push', ['ops' => []], $d['headers'])->assertOk();
        foreach (["$id.".substr($key, 0, -1), "$id.{$key}x", "$id.", "$id.AAAA", $id] as $bad) {
            $this->postJson('/sync/push', ['ops' => []], ['Authorization' => 'Device '.$bad])->assertStatus(401);
        }
    }

    public function test_device_key_is_stored_hashed_only(): void
    {
        $d = $this->pairedDevice();
        $key = explode('.', substr($d['headers']['Authorization'], 7), 2)[1];
        $this->assertSame(0, DB::table('devices')->where('key_hash', $key)->count());
        $this->assertSame(hash('sha256', $key), DB::table('devices')->value('key_hash'));
        $this->assertStringNotContainsString('key_hash', $this->getJson('/admin/devices', $d['admin'])->getContent());
    }

    public function test_operation_content_is_returned_byte_for_byte(): void
    {
        $a = $this->pairedDevice();
        $code = $this->postJson('/admin/devices/pairing-code', ['kind' => 'kds'], $a['admin'])->json('code');
        $p = $this->postJson('/devices/pair', ['code' => $code, 'name' => 'Cuisine'])->json();
        $B = ['Authorization' => 'Device '.$p['deviceId'].'.'.$p['deviceKey']];
        $payload = '{ "nom":"Café déjà été — 12 500 FCFA", "montant": 1.50,  "x":[1,2,{"a":null}] }';
        $this->postJson('/sync/push', ['ops' => [$this->op('exact', 'stock_event', $payload)]], $a['headers']);
        $this->assertSame($payload, $this->getJson('/sync/pull', $B)->json('ops.0.payload'));
    }

    public function test_push_is_rate_limited_per_device(): void
    {
        $d = $this->pairedDevice();
        for ($i = 0; $i < 120; $i++) {
            $this->postJson('/sync/push', ['ops' => []], $d['headers'])->assertOk();
        }
        $this->postJson('/sync/push', ['ops' => []], $d['headers'])->assertStatus(429);
        $this->travelTo(now()->addSeconds(61));
        $this->postJson('/sync/push', ['ops' => []], $d['headers'])->assertOk();
    }

    public function test_encrypted_backup_is_stored_as_is_and_returned_untouched(): void
    {
        \Illuminate\Support\Facades\Storage::fake('local');
        $d = $this->pairedDevice();
        $blob = 'FFENC1'.random_bytes(80);
        $this->call('PUT', '/sync/backup', [], [], [], $this->transformHeadersToServerVars($d['headers'] + ['X-Sha256' => hash('sha256', $blob)]), $blob)->assertCreated();
        $r = $this->call('GET', '/sync/backup/latest', [], [], [], $this->transformHeadersToServerVars($d['headers']));
        $r->assertOk();
        $this->assertSame($blob, $r->getContent());
        $this->assertStringEndsWith('.sqlite.enc', $r->headers->get('X-Backup-Name'));
        // ni gzip ni chiffré par la caisse : toujours refusé
        $this->call('PUT', '/sync/backup', [], [], [], $this->transformHeadersToServerVars($d['headers']), 'n\'importe quoi du tout, pas un fichier')->assertStatus(400);
    }

    public function test_full_backup_is_stored_checked_rotated_and_restorable_by_a_new_device(): void
    {
        \Illuminate\Support\Facades\Storage::fake('local');
        config(['fastfood.backup_keep' => 2]);
        $d = $this->pairedDevice();
        $data = gzencode('SQLite format 3 fausse base de test '.str_repeat('x', 100));
        $this->call('PUT', '/sync/backup', [], [], [], $this->transformHeadersToServerVars($d['headers'] + ['X-Sha256' => hash('sha256', $data)]), $data)->assertCreated()->assertJsonPath('bytes', strlen($data));
        // pas du gzip, ou empreinte fausse : refusé
        $this->call('PUT', '/sync/backup', [], [], [], $this->transformHeadersToServerVars($d['headers']), 'pas du gzip du tout, juste du texte')->assertStatus(400)->assertJsonPath('error.code', 'INVALID_BACKUP');
        $this->call('PUT', '/sync/backup', [], [], [], $this->transformHeadersToServerVars($d['headers'] + ['X-Sha256' => str_repeat('0', 64)]), $data)->assertStatus(400)->assertJsonPath('error.code', 'CHECKSUM_MISMATCH');
        // sans clé de poste : refusé
        $this->call('PUT', '/sync/backup', [], [], [], [], $data)->assertStatus(401);
        // rotation : on ne garde que les 2 plus récentes
        foreach ([1, 2, 3] as $i) {
            $this->travelTo(now()->addMinutes($i));
            $this->call('PUT', '/sync/backup', [], [], [], $this->transformHeadersToServerVars($d['headers']), gzencode("v$i".str_repeat('y', 40)))->assertCreated();
        }
        $this->assertCount(2, $this->getJson('/sync/backups', $d['headers'])->assertOk()->json('backups'));
        // un nouveau PC (autre poste appairé) récupère la plus récente
        $new = $this->pairedDevice('pos', $d['admin']);
        $r = $this->call('GET', '/sync/backup/latest', [], [], [], $this->transformHeadersToServerVars($new['headers']));
        $r->assertOk();
        $this->assertSame('v3'.str_repeat('y', 40), gzdecode($r->getContent()));
    }
}
