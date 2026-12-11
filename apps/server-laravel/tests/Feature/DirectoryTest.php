<?php

namespace Tests\Feature;

use Tests\TestCase;

class DirectoryTest extends TestCase
{
    public function test_the_manager_creates_staff_and_config_on_the_server_and_a_register_retrieves_them(): void
    {
        \Illuminate\Support\Facades\Storage::fake('local');
        $admin = $this->adminHeaders();
        $d = $this->pairedDevice('pos', $admin);

        // le gérant crée un caissier et une cuisinière (PIN stocké haché, jamais renvoyé à la PWA)
        $id = $this->postJson('/admin/staff', ['name' => 'Awa', 'role' => 'cashier', 'pin' => '1111'], $admin)->assertCreated()->json('id');
        $this->postJson('/admin/staff', ['name' => 'Ibou', 'role' => 'kitchen', 'pin' => '3333', 'access' => ['pwa']], $admin)->assertCreated();
        $list = $this->getJson('/admin/staff', $admin)->assertOk();
        $this->assertCount(2, $list->json('users'));
        $this->assertStringNotContainsString('pbkdf2', $list->getContent());
        $this->postJson('/admin/staff', ['name' => 'X', 'role' => 'cashier', 'pin' => '12'], $admin)->assertStatus(400);
        $this->postJson('/admin/staff', ['name' => 'X', 'role' => 'roi', 'pin' => '1234'], $admin)->assertStatus(400);

        // configuration
        $cfg = ['establishment' => ['name' => 'Dr. Food', 'phone' => '77 000 00 00'], 'receiptFooter' => 'Merci !', 'receiptWidth' => 42, 'printer' => ['style' => 'brand', 'logoGap' => 8, 'name' => 'IMPRIMANTE-SECRETE']];
        $this->putJson('/admin/config', ['settings' => $cfg], $admin)->assertOk()->assertJsonPath('version', 1);
        $this->putJson('/admin/config', ['settings' => ['receiptFooter' => 'x']], $admin)->assertStatus(400);

        // le poste caisse récupère comptes + configuration
        $r = $this->getJson('/sync/config', $d['headers'])->assertOk();
        $this->assertSame('Dr. Food', $r->json('config.settings.establishment.name'));
        $this->assertNotNull($r->json('configUpdatedAt'));
        $this->assertArrayNotHasKey('name', $r->json('config.settings.printer')); // l'imprimante reste propre à chaque PC
        $this->assertCount(2, $r->json('users'));
        $awa = collect($r->json('users'))->firstWhere('id', $id);
        $this->assertStringStartsWith('pbkdf2$', $awa['pinHash']);
        $this->assertSame(['desktop'], $awa['access']);
        $this->assertMatchesRegularExpression('/^\d{4}-\d\d-\d\dT.*Z$/', $awa['updatedAt']);

        // désactivation et nouveau PIN : le poste le voit à la synchro suivante ; version de config en hausse
        $this->putJson('/admin/staff/'.$id, ['active' => false, 'pin' => '2222'], $admin)->assertOk();
        $r2 = $this->getJson('/sync/config', $d['headers'])->assertOk();
        $this->assertFalse(collect($r2->json('users'))->firstWhere('id', $id)['active']);
        $this->assertNotSame($awa['pinHash'], collect($r2->json('users'))->firstWhere('id', $id)['pinHash']);
        $this->putJson('/admin/config', ['settings' => $cfg], $admin)->assertOk()->assertJsonPath('version', 2);
    }

    public function test_a_register_pushes_accounts_and_settings_created_locally_and_the_latest_wins(): void
    {
        \Illuminate\Support\Facades\Storage::fake('local');
        $admin = $this->adminHeaders();
        $d = $this->pairedDevice('pos', $admin);
        $pin = 'pbkdf2$'.str_repeat('a', 32).'$'.str_repeat('b', 64);

        // compte créé sur le PC : il monte au serveur et apparaît dans la PWA du gérant
        $u = ['id' => 'u-mariama', 'name' => 'Mariama', 'role' => 'cashier', 'pinHash' => $pin, 'access' => ['desktop'], 'active' => true, 'updatedAt' => '2030-01-01T10:00:00.000Z'];
        $this->putJson('/sync/staff', ['users' => [$u, ['id' => 'mauvais id!', 'name' => 'X', 'role' => 'cashier', 'pinHash' => $pin, 'updatedAt' => '2030-01-01T10:00:00.000Z']]], $d['headers'])->assertOk()->assertJsonPath('applied', 1);
        $names = collect($this->getJson('/admin/staff', $admin)->assertOk()->json('users'))->pluck('name')->all();
        $this->assertSame(['Mariama'], $names);

        // une version plus ancienne n'écrase pas ; une plus récente oui
        $this->putJson('/sync/staff', ['users' => [$u + ['x' => 1], ['name' => 'Vieux nom', 'updatedAt' => '2029-01-01T00:00:00.000Z'] + $u]], $d['headers'])->assertOk()->assertJsonPath('applied', 0);
        $this->putJson('/sync/staff', ['users' => [['name' => 'Mariama S.', 'updatedAt' => '2030-06-01T00:00:00.000Z'] + $u]], $d['headers'])->assertOk()->assertJsonPath('applied', 1);
        $r = $this->getJson('/sync/config', $d['headers'])->json('users.0');
        $this->assertSame('Mariama S.', $r['name']);
        $this->assertSame('2030-06-01T00:00:00.000Z', $r['updatedAt']); // l'horodatage du poste est conservé : pas d'aller-retour
        // le gérant change ensuite le PIN en ligne : même si la date du poste est « dans le futur » (horloge du PC en avance),
        // sa modification passe après la dernière connue ; la caisse la reprendra au lieu de renvoyer l'ancien PIN
        $this->putJson('/admin/staff/u-mariama', ['pin' => '4242'], $admin)->assertOk();
        $r = $this->getJson('/sync/config', $d['headers'])->json('users.0');
        $this->assertSame('2030-06-01T00:00:01.000Z', $r['updatedAt']);
        $this->assertNotSame($pin, $r['pinHash']);
        // la caisse renvoie sa version d'avant (même seconde, millisecondes en plus) : refusée
        $this->putJson('/sync/staff', ['users' => [['name' => 'Mariama S.', 'updatedAt' => '2030-06-01T00:00:00.500Z'] + $u]], $d['headers'])->assertOk()->assertJsonPath('applied', 0);
        $this->putJson('/sync/staff', ['users' => [['name' => 'Mariama S.', 'updatedAt' => '2030-06-01T00:00:01.400Z'] + $u]], $d['headers'])->assertOk()->assertJsonPath('applied', 0); // même seconde que la version en ligne

        // réglages poussés par le poste (sans nom d'imprimante)
        $cfg = ['establishment' => ['name' => 'Dr. Food'], 'receiptFooter' => 'Depuis le PC', 'printer' => ['style' => 'compact', 'name' => 'SECRET']];
        $this->putJson('/sync/config', ['settings' => $cfg, 'updatedAt' => '2030-01-01T00:00:00.000Z'], $d['headers'])->assertOk()->assertJsonPath('applied', true);
        $this->putJson('/sync/config', ['settings' => $cfg, 'updatedAt' => '2029-01-01T00:00:00.000Z'], $d['headers'])->assertOk()->assertJsonPath('applied', false);
        $this->putJson('/sync/config', ['settings' => ['receiptFooter' => 'x'], 'updatedAt' => '2031-01-01T00:00:00.000Z'], $d['headers'])->assertStatus(400);
        $g = $this->getJson('/sync/config', $d['headers'])->assertOk();
        $this->assertSame('Depuis le PC', $g->json('config.settings.receiptFooter'));
        $this->assertSame('compact', $g->json('config.settings.printer.style'));
        $this->assertArrayNotHasKey('name', $g->json('config.settings.printer'));
        $this->assertSame('2030-01-01T00:00:00.000Z', $g->json('configUpdatedAt'));
        $this->putJson('/sync/staff', ['users' => 'non'], $d['headers'])->assertStatus(400);
        $this->putJson('/sync/staff', ['users' => []])->assertStatus(401);
    }

    public function test_only_admins_and_managers_reach_the_directory_and_only_admins_create_managers(): void
    {
        $this->makeUser('compta', 'accountant');
        $c = $this->bearer($this->login('compta', self::PASS, null, '10.0.0.7')->json('accessToken'));
        $this->getJson('/admin/staff', $c)->assertStatus(403);
        $this->getJson('/admin/staff')->assertStatus(401);
        $this->makeUser('fatou', 'manager');
        $m = $this->bearer($this->enrollAndLogin('fatou', self::PASS, '10.0.0.8')['login']['accessToken']);
        $this->postJson('/admin/staff', ['name' => 'Awa', 'role' => 'cashier', 'pin' => '1111'], $m)->assertCreated();
        $this->postJson('/admin/staff', ['name' => 'Boss', 'role' => 'manager', 'pin' => '1111'], $m)->assertStatus(403);
    }

    public function test_the_admin_deletes_a_staff_member_and_registers_cannot_bring_it_back(): void
    {
        \Illuminate\Support\Facades\Storage::fake('local');
        $admin = $this->adminHeaders();
        $d = $this->pairedDevice('pos', $admin);
        $id = $this->postJson('/admin/staff', ['name' => 'Awa', 'role' => 'cashier', 'pin' => '1111'], $admin)->assertCreated()->json('id');
        // un gérant ne supprime pas
        $this->makeUser('fatou', 'manager');
        $m = $this->bearer($this->enrollAndLogin('fatou', self::PASS, '10.0.0.8')['login']['accessToken']);
        $this->postJson('/admin/staff/'.$id.'/remove', [], $m)->assertStatus(403);

        $this->postJson('/admin/staff/'.$id.'/remove', [], $admin)->assertOk();
        $this->assertNotContains($id, collect($this->getJson('/admin/staff', $admin)->json('users'))->pluck('id')->all());
        $this->putJson('/admin/staff/'.$id, ['active' => true], $admin)->assertStatus(404);
        $this->postJson('/admin/staff/'.$id.'/remove', [], $admin)->assertStatus(404);
        // la caisse reçoit la suppression
        $awa = collect($this->getJson('/sync/config', $d['headers'])->json('users'))->firstWhere('id', $id);
        $this->assertTrue($awa['deleted']);
        $this->assertFalse($awa['active']);
        // une caisse en retard (même « plus récente ») ne le fait pas revivre
        $this->putJson('/sync/staff', ['users' => [['id' => $id, 'name' => 'Awa', 'role' => 'cashier', 'pinHash' => $awa['pinHash'], 'access' => ['desktop'], 'active' => true, 'updatedAt' => '2099-01-01T00:00:00.000Z']]], $d['headers'])->assertOk()->assertJsonPath('applied', 0);
        $this->assertNotContains($id, collect($this->getJson('/admin/staff', $admin)->json('users'))->pluck('id')->all());
        // suppression faite au poste : elle monte au serveur
        $pin = 'pbkdf2$'.str_repeat('a', 32).'$'.str_repeat('b', 64);
        $this->putJson('/sync/staff', ['users' => [['id' => 'u-moussa', 'name' => 'Moussa', 'role' => 'cashier', 'pinHash' => $pin, 'access' => [], 'active' => false, 'deleted' => true, 'updatedAt' => '2030-01-01T10:00:00.000Z']]], $d['headers'])->assertOk();
        $this->assertNotContains('u-moussa', collect($this->getJson('/admin/staff', $admin)->json('users'))->pluck('id')->all());
    }
}
