<?php

namespace Tests\Feature;

use Tests\TestCase;

class RemoteTest extends TestCase
{
    public function test_the_register_publishes_snapshots_and_the_manager_reads_them_read_only(): void
    {
        $d = $this->pairedDevice();
        $payload = ['open' => true, 'kpis' => ['total' => 5100], 'tickets' => [['number' => 'C1-0001', 'total' => 1700]]];
        $r = $this->putJson('/sync/snapshot', ['items' => ['live' => ['hash' => 'x', 'data' => $payload], 'session:abc-1' => ['data' => ['ok' => 1]]]], $d['headers'])->assertOk();
        $this->assertSame(2, $r->json('stored'));

        // le gérant (2FA) lit ; le hachage évite de renvoyer ce qu'il a déjà
        $this->makeUser('fatou', 'manager');
        $m = $this->bearer($this->enrollAndLogin('fatou', self::PASS, '10.0.0.2')['login']['accessToken']);
        $live = $this->getJson('/remote/s/live', $m)->assertOk();
        $this->assertSame($payload, $live->json('data'));
        $hash = $live->json('hash');
        $this->getJson('/remote/s/live?h='.$hash, $m)->assertOk()->assertJsonPath('unchanged', true)->assertJsonMissingPath('data');
        $this->getJson('/remote/s/live?h=autre', $m)->assertOk()->assertJsonPath('data.kpis.total', 5100);
        $this->getJson('/remote/s/session:abc-1', $m)->assertOk()->assertJsonPath('data.ok', 1);
        $this->getJson('/remote/s/inconnu', $m)->assertOk()->assertJsonPath('empty', true)->assertJsonMissingPath('data');
        $this->getJson('/remote/s/a%20b', $m)->assertStatus(404);

        // mise à jour et suppression
        $this->putJson('/sync/snapshot', ['items' => ['live' => ['data' => ['open' => false]]], 'remove' => ['session:abc-1', 'rien']], $d['headers'])->assertOk();
        $this->getJson('/remote/s/live', $m)->assertJsonPath('data.open', false);
        $this->getJson('/remote/s/session:abc-1', $m)->assertOk()->assertJsonPath('empty', true);

        // état : dernier envoi et postes
        $st = $this->getJson('/remote/status', $m)->assertOk();
        $this->assertNotNull($st->json('lastPublishAt'));
        $this->assertSame('Caisse 1', $st->json('devices.0.name'));
        // lecture seule : aucune écriture par la route du gérant
        $this->putJson('/remote/s/live', ['data' => 1], $m)->assertStatus(405);
        $this->putJson('/sync/snapshot', ['items' => ['live' => ['data' => 1]]], $m)->assertStatus(401);
    }

    public function test_a_new_register_reads_the_server_config_before_installing(): void
    {
        \Illuminate\Support\Facades\Storage::fake('local');
        $d = $this->pairedDevice();
        $this->getJson('/sync/config', $d['headers'])->assertOk()->assertJsonPath('hasBackup', false)->assertJsonPath('config', null);
        $this->putJson('/sync/snapshot', ['items' => ['settings' => ['data' => ['settings' => ['establishment' => ['name' => 'Dr. Food']]]]]], $d['headers'])->assertOk();
        $this->getJson('/sync/config', $d['headers'])->assertOk()->assertJsonPath('config.settings.establishment.name', 'Dr. Food');
        $this->call('PUT', '/sync/backup', [], [], [], $this->transformHeadersToServerVars($d['headers']), "\x1f\x8b".str_repeat('x', 40))->assertStatus(201);
        $this->getJson('/sync/config', $d['headers'])->assertOk()->assertJsonPath('hasBackup', true);
        $this->getJson('/sync/config')->assertStatus(401);
    }

    public function test_only_pwa_roles_can_read_and_everyone_must_be_authenticated(): void
    {
        $d = $this->pairedDevice();
        $this->putJson('/sync/snapshot', ['items' => ['live' => ['data' => ['a' => 1]]]], $d['headers'])->assertOk();
        $this->getJson('/remote/s/live')->assertStatus(401);
        $this->getJson('/remote/status')->assertStatus(401);
        $this->getJson('/remote/s/live', ['Authorization' => 'Device '.$d['id'].'.x'])->assertStatus(401);
        // le comptable lit ; la cuisine, non
        $this->makeUser('compta', 'accountant');
        $this->makeUser('cuisine', 'kitchen');
        foreach (['compta' => 200, 'cuisine' => 403] as $user => $code) {
            $tok = $this->login($user, self::PASS, null, '10.0.0.'.(strlen($user) + 3))->json('accessToken');
            $this->getJson('/remote/s/live', $this->bearer($tok))->assertStatus($code);
        }
    }

    public function test_invalid_publications_are_refused_and_nothing_is_half_written(): void
    {
        $d = $this->pairedDevice();
        $this->putJson('/sync/snapshot', ['items' => ['ok' => ['data' => 1], 'mauvaise clé' => ['data' => 2]]], $d['headers'])->assertStatus(400)->assertJsonPath('error.code', 'INVALID_ITEM');
        $this->assertSame(0, \Illuminate\Support\Facades\DB::table('remote_snapshots')->count()); // tout ou rien
        $this->putJson('/sync/snapshot', ['items' => [['data' => 1]]], $d['headers'])->assertStatus(400);
        $this->putJson('/sync/snapshot', ['items' => ['x' => ['data' => str_repeat('a', 3 * 1024 * 1024 + 1)]]], $d['headers'])->assertStatus(413);
        $this->putJson('/sync/snapshot', ['items' => 'non', 'remove' => []], $d['headers'])->assertStatus(400);
    }

    public function test_manager_is_told_when_a_new_device_pairs_and_finishes_its_first_sync(): void
    {
        $admin = $this->adminHeaders();
        $this->makeUser('fatou', 'manager');
        $m = $this->bearer($this->enrollAndLogin('fatou', self::PASS, '10.0.0.2')['login']['accessToken']);
        $this->getJson('/remote/events', $m)->assertOk()->assertJsonCount(0, 'events');

        $d = $this->pairedDevice('pos', $admin);
        $ev = $this->getJson('/remote/events', $m)->assertOk()->json('events');
        $this->assertSame(['paired'], array_column($ev, 'kind'));
        $this->assertSame('Caisse 1', $ev[0]['device']);

        // première synchronisation terminée (une seule fois, même si la caisse relit ensuite)
        $this->getJson('/sync/pull?cursor=0&limit=200', $d['headers'])->assertOk();
        $this->getJson('/sync/pull?cursor=0&limit=200', $d['headers'])->assertOk();
        $kinds = array_column($this->getJson('/remote/events', $m)->json('events'), 'kind');
        sort($kinds);
        $this->assertSame(['first_sync', 'paired'], $kinds);
        $this->assertNotNull($this->getJson('/admin/devices', $m)->json('devices.0.first_sync_at'));

        // le personnel de cuisine ne voit pas ces événements
        $this->postJson('/admin/users', ['username' => 'cuisine1', 'role' => 'kitchen', 'password' => self::PASS], $admin)->assertCreated();
        $k = $this->bearer($this->login('cuisine1')->json('accessToken'));
        $this->getJson('/remote/events', $k)->assertStatus(403);
    }
}
