<?php

namespace Tests\Feature;

use Tests\TestCase;

class AdminTest extends TestCase
{
    public function test_only_admin_creates_accounts_manager_reads_kitchen_has_no_access(): void
    {
        $admin = $this->adminHeaders();
        $this->postJson('/admin/users', ['username' => 'gerant', 'displayName' => 'Gérant', 'role' => 'manager', 'password' => self::PASS], $admin)->assertCreated();
        $this->postJson('/admin/users', ['username' => 'cuisine1', 'role' => 'kitchen', 'password' => self::PASS], $admin)->assertCreated();
        $this->postJson('/admin/users', ['username' => 'cuisine1', 'role' => 'kitchen', 'password' => self::PASS], $admin)->assertStatus(409)->assertJsonPath('error.code', 'USERNAME_TAKEN');
        $this->postJson('/admin/users', ['username' => 'x1x', 'role' => 'kitchen', 'password' => 'faible'], $admin)->assertStatus(422)->assertJsonPath('error.code', 'WEAK_PASSWORD');
        $this->postJson('/admin/users', ['username' => 'x1x', 'role' => 'dieu', 'password' => self::PASS], $admin)->assertStatus(422)->assertJsonPath('error.code', 'INVALID_ROLE');
        $this->postJson('/admin/users', ['username' => 'a b', 'role' => 'kitchen', 'password' => self::PASS], $admin)->assertStatus(422)->assertJsonPath('error.code', 'INVALID_USERNAME');

        $m = $this->bearer($this->enrollAndLogin('gerant', self::PASS, '10.0.0.2')['login']['accessToken']);
        $this->getJson('/admin/users', $m)->assertOk();
        $this->postJson('/admin/users', ['username' => 'z1z', 'role' => 'kitchen', 'password' => self::PASS], $m)->assertStatus(403);
        $this->postJson('/admin/devices/pairing-code', ['kind' => 'pos'], $m)->assertStatus(403);

        $k = $this->bearer($this->login('cuisine1')->json('accessToken'));
        $this->getJson('/admin/users', $k)->assertStatus(403);
        $this->getJson('/admin/devices', $k)->assertStatus(403);
        $this->getJson('/admin/users')->assertStatus(401);
        $this->getJson('/admin/users', $this->bearer('n.importe.quoi'))->assertStatus(401);
    }

    public function test_deactivated_account_loses_access_immediately(): void
    {
        $admin = $this->adminHeaders();
        $id = $this->postJson('/admin/users', ['username' => 'cuisine1', 'role' => 'kitchen', 'password' => self::PASS], $admin)->json('id');
        $k = $this->login('cuisine1')->json();
        $this->getJson('/me', $this->bearer($k['accessToken']))->assertOk();
        $this->postJson("/admin/users/$id/active", ['active' => false], $admin)->assertOk();
        $this->getJson('/me', $this->bearer($k['accessToken']))->assertStatus(401);
        $this->postJson('/auth/refresh', ['refreshToken' => $k['refreshToken']])->assertStatus(401);
        $this->login('cuisine1')->assertStatus(401);
        $this->postJson("/admin/users/$id/active", ['active' => true], $admin)->assertOk();
        $this->login('cuisine1')->assertOk();
    }

    public function test_admin_lists_and_cuts_sessions_remotely(): void
    {
        $admin = $this->adminHeaders();
        $this->postJson('/admin/users', ['username' => 'cuisine1', 'role' => 'kitchen', 'password' => self::PASS], $admin)->assertCreated();
        $k = $this->withHeaders(['User-Agent' => 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari/605.1'])->ip('10.0.0.9')->postJson('/auth/login', ['username' => 'cuisine1', 'password' => self::PASS])->json();
        $list = $this->getJson('/admin/sessions', $admin)->assertOk()->json('sessions');
        $row = collect($list)->firstWhere('username', 'cuisine1');
        $this->assertSame('iPhone Safari', $row['device']);
        $this->assertSame('10.0.0.9', $row['ip']);
        $this->assertTrue(collect($list)->firstWhere('username', 'patron')['current']);

        $this->postJson('/admin/sessions/'.$row['id'].'/revoke', [], $admin)->assertOk();
        $this->getJson('/me', $this->bearer($k['accessToken']))->assertStatus(401);
        $this->postJson('/auth/refresh', ['refreshToken' => $k['refreshToken']])->assertStatus(401)->assertJsonPath('error.code', 'SESSION_REVOKED');
        $this->assertNull(collect($this->getJson('/admin/sessions', $admin)->json('sessions'))->firstWhere('username', 'cuisine1'));

        $k2 = $this->login('cuisine1')->json();
        $this->postJson('/admin/sessions/revoke-all', [], $admin)->assertOk()->assertJsonPath('revoked', 1);
        $this->getJson('/me', $this->bearer($k2['accessToken']))->assertStatus(401);
        $this->getJson('/me', $admin)->assertOk(); // l'administrateur garde sa propre session
        $this->postJson('/admin/sessions/'.str_repeat('a', 32).'/revoke', [], $admin)->assertStatus(404);
    }

    public function test_admin_cannot_deactivate_themselves_and_body_is_validated(): void
    {
        $admin = $this->adminHeaders();
        $me = $this->getJson('/me', $admin)->json('id');
        $this->postJson("/admin/users/$me/active", ['active' => false], $admin)->assertStatus(409)->assertJsonPath('error.code', 'CANNOT_DEACTIVATE_SELF');
        $this->postJson("/admin/users/$me/active", ['active' => 'non'], $admin)->assertStatus(400);
        $this->postJson('/admin/users/'.str_repeat('a', 32).'/active', ['active' => false], $admin)->assertStatus(404)->assertJsonPath('error.code', 'USER_NOT_FOUND');
        $this->postJson('/admin/users/pas-un-id/active', ['active' => false], $admin)->assertStatus(404);
    }

    public function test_2fa_reset_forces_re_enrolment_and_cuts_sessions(): void
    {
        $admin = $this->adminHeaders();
        $this->postJson('/admin/users', ['username' => 'gerant', 'role' => 'manager', 'password' => self::PASS], $admin);
        $m = $this->enrollAndLogin('gerant', self::PASS, '10.0.0.3');
        $id = $m['login']['user']['id'];
        $this->postJson("/admin/users/$id/reset-totp", [], $admin)->assertOk();
        $this->postJson('/auth/refresh', ['refreshToken' => $m['login']['refreshToken']])->assertStatus(401);
        $this->getJson('/me', $this->bearer($m['login']['accessToken']))->assertStatus(401);
        $this->login('gerant', self::PASS, null, '10.0.0.3')->assertOk(); // 2FA retirée : le mot de passe suffit, il pourra la réactiver
    }

    public function test_user_list_never_exposes_secrets(): void
    {
        $admin = $this->adminHeaders();
        $body = $this->getJson('/admin/users', $admin)->assertOk()->getContent();
        $this->assertStringNotContainsString('password', $body);
        $this->assertStringNotContainsString('totp_secret', $body);
    }
}
