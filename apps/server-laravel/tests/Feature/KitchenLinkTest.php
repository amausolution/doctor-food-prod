<?php

namespace Tests\Feature;

use App\Models\User;
use Tests\TestCase;

class KitchenLinkTest extends TestCase
{
    public function test_manager_creates_a_kitchen_link_the_tablet_uses_then_revokes_it(): void
    {
        $admin = $this->adminHeaders();
        $d = $this->pairedDevice('pos', $admin);
        $this->makeUser('cuisine1', 'kitchen');
        $this->makeUser('caisse1', 'cashier');
        $kid = User::where('username', 'cuisine1')->value('id');

        // seul un compte cuisine actif peut recevoir un lien
        $this->postJson('/admin/kitchen-links', ['userId' => User::where('username', 'caisse1')->value('id')], $admin)->assertStatus(422);
        $token = $this->postJson('/admin/kitchen-links', ['userId' => $kid, 'label' => 'Tablette cuisine'], $admin)->assertStatus(201)->json('token');
        $this->assertSame(1, count($this->getJson('/admin/kitchen-links', $admin)->json('links')));
        $this->assertStringNotContainsString($token, json_encode($this->getJson('/admin/kitchen-links', $admin)->json()));

        // lien erroné refusé ; lien valable : session de cuisine sans mot de passe
        $this->postJson('/auth/kitchen-link', ['token' => 'abc.def'])->assertStatus(401)->assertJsonPath('error.code', 'INVALID_LINK');
        $s = $this->postJson('/auth/kitchen-link', ['token' => $token])->assertOk();
        $this->assertSame('kitchen', $s->json('user.role'));
        $kh = $this->bearer($s->json('accessToken'));

        // la cuisine voit ses instantanés, pas ceux du gérant, ni les commandes de gestion
        $this->putJson('/sync/snapshot', ['items' => ['kitchen' => ['hash' => 'x', 'data' => ['tickets' => []]], 'summary' => ['hash' => 'y', 'data' => ['total' => 1]]], 'remove' => []], $d['headers'])->assertOk();
        $this->getJson('/remote/s/kitchen', $kh)->assertOk()->assertJsonPath('data.tickets', []);
        $this->getJson('/kitchen/stock', $kh)->assertOk()->assertJsonStructure(['items']);
        $this->getJson('/remote/s/summary', $kh)->assertStatus(403);
        $this->getJson('/remote/status', $kh)->assertStatus(403);
        $this->getJson('/admin/users', $kh)->assertStatus(403);
        $this->postJson('/admin/commands', ['type' => 'sessions.revoke', 'payload' => []], $kh)->assertStatus(403);
        $this->postJson('/admin/commands', ['type' => 'kitchen.bump', 'payload' => ['id' => 'o1']], $kh)->assertStatus(202);
        $this->postJson('/admin/commands', ['type' => 'kitchen.status', 'payload' => ['id' => 'o1', 'status' => 'bidon']], $kh)->assertStatus(400);
        $this->postJson('/admin/commands', ['type' => 'kitchen.ingredient.take', 'payload' => ['id' => 'bread', 'qty' => 0]], $kh)->assertStatus(400);
        $this->postJson('/admin/commands', ['type' => 'kitchen.ingredient.take', 'payload' => ['id' => 'bread', 'qty' => 5]], $kh)->assertStatus(202);
        $this->postJson('/admin/commands', ['type' => 'kitchen.ingredient.discard', 'payload' => ['id' => 'bread']], $kh)->assertStatus(202);
        $this->putJson('/sync/snapshot', ['items' => ['kitchen-ingredients' => ['hash' => 'z', 'data' => ['items' => []]]], 'remove' => []], $d['headers'])->assertOk();
        $this->getJson('/remote/s/kitchen-ingredients', $kh)->assertOk();
        $cmds = $this->getJson('/sync/commands', $d['headers'])->json('commands');
        $this->assertSame('kitchen.bump', $cmds[0]['type']);
        $this->assertSame(5, $cmds[1]['payload']['qty']);
        $this->assertSame('o1', $cmds[0]['payload']['id']);

        // le gérant révoque : la tablette est déconnectée, le lien ne marche plus
        $id = $this->getJson('/admin/kitchen-links', $admin)->json('links.0.id');
        $this->postJson("/admin/kitchen-links/{$id}/revoke", [], $admin)->assertOk();
        $this->getJson('/remote/s/kitchen', $kh)->assertStatus(401);
        $this->postJson('/auth/kitchen-link', ['token' => $token])->assertStatus(401);
    }

    public function test_cook_logs_in_with_name_and_pin_from_the_team_list(): void
    {
        $admin = $this->adminHeaders();
        $d = $this->pairedDevice('pos', $admin);
        $mk = fn (string $name, string $role, array $access, string $pin = '4321') => $this->postJson('/admin/staff', ['name' => $name, 'role' => $role, 'pin' => $pin, 'access' => $access], $admin)->assertStatus(201)->json('id');
        $cook = $mk('Moussa', 'kitchen', ['pwa']);
        $mk('Awa', 'cashier', ['desktop']);
        $mk('Sans PWA', 'kitchen', ['desktop']);

        // la liste ne montre que les cuisiniers avec accès PWA (noms seulement)
        $ops = $this->getJson('/auth/kitchen-operators')->assertOk()->json('operators');
        $this->assertSame(['Moussa'], array_column($ops, 'name'));
        $this->assertStringNotContainsString('pin', strtolower(json_encode($ops)));

        // mauvais code, puis bon code
        $this->postJson('/auth/kitchen-pin', ['staffId' => $cook, 'pin' => '0000'])->assertStatus(401)->assertJsonPath('error.code', 'INVALID_CREDENTIALS');
        $s = $this->postJson('/auth/kitchen-pin', ['staffId' => $cook, 'pin' => '4321'])->assertOk();
        $this->assertSame('kitchen', $s->json('user.role'));
        $this->assertSame('Moussa', $s->json('user.displayName'));
        $kh = $this->bearer($s->json('accessToken'));
        $this->putJson('/sync/snapshot', ['items' => ['kitchen' => ['hash' => 'x', 'data' => ['tickets' => []]]], 'remove' => []], $d['headers'])->assertOk();
        $this->getJson('/remote/s/kitchen', $kh)->assertOk();
        $this->getJson('/admin/users', $kh)->assertStatus(403);
        // le compte technique n'encombre pas la liste des comptes en ligne
        $this->assertNotContains('Moussa', array_column($this->getJson('/admin/users', $admin)->json('users'), 'display_name'));

        // un compte caisse ou sans accès PWA ne peut pas entrer par ici
        $ids = collect($this->getJson('/admin/staff', $admin)->json('users'));
        $this->postJson('/auth/kitchen-pin', ['staffId' => $ids->firstWhere('name', 'Awa')['id'], 'pin' => '4321'])->assertStatus(401);

        // blocage après 5 essais ratés
        for ($i = 0; $i < 5; $i++) {
            $this->postJson('/auth/kitchen-pin', ['staffId' => $cook, 'pin' => '1111']);
        }
        $this->postJson('/auth/kitchen-pin', ['staffId' => $cook, 'pin' => '4321'])->assertStatus(429);
    }

    public function test_link_for_a_team_cook_and_deactivation_cuts_access(): void
    {
        $admin = $this->adminHeaders();
        $cook = $this->postJson('/admin/staff', ['name' => 'Ali', 'role' => 'kitchen', 'pin' => '5678', 'access' => ['pwa']], $admin)->assertStatus(201)->json('id');
        $token = $this->postJson('/admin/kitchen-links', ['staffId' => $cook, 'label' => 'Tablette 2'], $admin)->assertStatus(201)->json('token');
        $kh = $this->bearer($this->postJson('/auth/kitchen-link', ['token' => $token])->assertOk()->json('accessToken'));
        $this->getJson('/remote/s/kitchen', $kh)->assertOk();
        // le gérant désactive le cuisinier : la session et le lien ne marchent plus
        $this->putJson("/admin/staff/{$cook}", ['name' => 'Ali', 'role' => 'kitchen', 'access' => ['pwa'], 'active' => false], $admin)->assertOk();
        $this->getJson('/remote/s/kitchen', $kh)->assertStatus(401);
        $this->postJson('/auth/kitchen-link', ['token' => $token])->assertStatus(401);
        $this->postJson('/auth/kitchen-pin', ['staffId' => $cook, 'pin' => '5678'])->assertStatus(401);
    }

    public function test_an_admin_staff_account_cannot_be_deactivated(): void
    {
        $admin = $this->adminHeaders();
        $id = $this->postJson('/admin/staff', ['name' => 'Patron', 'role' => 'admin', 'pin' => '2468', 'access' => ['desktop', 'pwa']], $admin)->assertStatus(201)->json('id');
        $this->putJson("/admin/staff/{$id}", ['name' => 'Patron', 'role' => 'admin', 'access' => ['desktop', 'pwa'], 'active' => false], $admin)->assertStatus(409)->assertJsonPath('error.code', 'ADMIN_PROTECTED');
        $this->putJson("/admin/staff/{$id}", ['name' => 'Patron', 'role' => 'admin', 'access' => ['desktop'], 'active' => true], $admin)->assertOk();
    }
}
