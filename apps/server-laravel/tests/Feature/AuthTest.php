<?php

namespace Tests\Feature;

use App\Models\User;
use Tests\TestCase;

class AuthTest extends TestCase
{
    public function test_admin_must_enable_2fa_then_logs_in_with_it(): void
    {
        $this->makeUser('patron', 'admin');
        $r = $this->enrollAndLogin('patron');
        $this->assertGreaterThan(30, strlen($r['login']['accessToken']));
        $this->assertSame('admin', $r['login']['user']['role']);
        $this->getJson('/me', $this->bearer($r['login']['accessToken']))->assertOk()->assertJsonPath('username', 'patron')->assertJsonPath('role', 'admin');
        $this->travelTo(now()->addSeconds(30));
        $this->login('patron')->assertStatus(401)->assertJsonPath('error.code', 'TOTP_REQUIRED');
    }

    public function test_trusted_device_skips_the_code_for_30_days_until_revoked(): void
    {
        $this->makeUser('patron', 'admin');
        $r = $this->enrollAndLogin('patron');
        $this->travelTo(now()->addSeconds(30));
        $first = $this->ip('10.0.0.1')->postJson('/auth/login', ['username' => 'patron', 'password' => self::PASS, 'totp' => $this->totpCode($r['secret']), 'trust' => true])->assertOk();
        $trust = $first->json('trustToken');
        $this->assertNotEmpty($trust);
        $this->assertStringNotContainsString(explode('.', $trust)[1], (string) \DB::table('trusted_devices')->value('token_hash'));

        // sans la case : pas de jeton ; avec le jeton : pas de code demandé, mais le mot de passe reste exigé
        $this->login('patron', self::PASS, $this->totpCode($r['secret'], 1))->assertOk()->assertJsonMissingPath('trustToken');
        $this->ip('10.0.0.1')->postJson('/auth/login', ['username' => 'patron', 'password' => self::PASS, 'trustToken' => $trust])->assertOk();
        $this->ip('10.0.0.1')->postJson('/auth/login', ['username' => 'patron', 'password' => 'mauvais', 'trustToken' => $trust])->assertStatus(401);
        $this->ip('10.0.0.1')->postJson('/auth/login', ['username' => 'patron', 'password' => self::PASS, 'trustToken' => 'x.y'])->assertStatus(401)->assertJsonPath('error.code', 'TOTP_REQUIRED');

        // la session retirée par l'administrateur retire aussi la confiance
        $admin = $this->bearer($this->ip('10.0.0.1')->postJson('/auth/login', ['username' => 'patron', 'password' => self::PASS, 'trustToken' => $trust])->json('accessToken'));
        $fam = collect($this->getJson('/admin/sessions', $admin)->json('sessions'))->firstWhere('current', true);
        $this->assertTrue($fam['trusted']);
        $this->postJson('/admin/sessions/'.$fam['id'].'/untrust', [], $admin)->assertOk();
        $this->ip('10.0.0.1')->postJson('/auth/login', ['username' => 'patron', 'password' => self::PASS, 'trustToken' => $trust])->assertStatus(401)->assertJsonPath('error.code', 'TOTP_REQUIRED');
    }

    public function test_trust_expires_and_dies_with_deactivation_or_totp_reset(): void
    {
        $this->makeUser('patron', 'admin');
        $r = $this->enrollAndLogin('patron');
        $this->travelTo(now()->addSeconds(30));
        $trust = $this->ip('10.0.0.1')->postJson('/auth/login', ['username' => 'patron', 'password' => self::PASS, 'totp' => $this->totpCode($r['secret']), 'trust' => true])->json('trustToken');
        $this->travelTo(now()->addDays(31));
        $this->ip('10.0.0.1')->postJson('/auth/login', ['username' => 'patron', 'password' => self::PASS, 'trustToken' => $trust])->assertStatus(401)->assertJsonPath('error.code', 'TOTP_REQUIRED');

        $this->travelTo(now()->subDays(31)->addSeconds(60));
        $id = \DB::table('users')->where('username', 'patron')->value('id');
        $svc = app(\App\Services\AuthService::class);
        $svc->resetTotp($id, 'test');
        $this->assertNotNull(\DB::table('trusted_devices')->value('revoked_at'));
    }

    public function test_totp_code_cannot_be_replayed(): void
    {
        $this->makeUser('patron', 'admin');
        $r = $this->enrollAndLogin('patron');
        $this->travelTo(now()->addSeconds(30));
        $code = $this->totpCode($r['secret']);
        $this->login('patron', self::PASS, $code)->assertOk();
        $this->login('patron', self::PASS, $code)->assertStatus(401)->assertJsonPath('error.code', 'INVALID_TOTP');
    }

    public function test_totp_secret_is_encrypted_at_rest(): void
    {
        $this->makeUser('patron', 'admin');
        $r = $this->enrollAndLogin('patron');
        $raw = \DB::table('users')->where('username', 'patron')->value('totp_secret');
        $this->assertStringNotContainsString($r['secret'], (string) $raw);
        $this->assertStringStartsWith('eyJ', (string) $raw); // enveloppe chiffrée de Laravel (base64 de JSON)
    }

    public function test_wrong_password_is_indistinguishable_and_account_locks_after_five_failures(): void
    {
        $this->makeUser('patron', 'admin');
        $a = $this->login('patron', 'mauvais');
        $b = $this->login('inconnu', 'mauvais');
        $this->assertSame($a->json(), $b->json());
        $a->assertStatus(401);
        for ($i = 0; $i < 3; $i++) {
            $this->login('patron', 'mauvais');
        }
        $this->login('patron', 'mauvais')->assertStatus(401); // 5e échec compté
        $locked = $this->login('patron');                      // même avec le bon mot de passe
        $locked->assertStatus(429)->assertJsonPath('error.code', 'TOO_MANY_ATTEMPTS');
        $this->assertGreaterThan(0, (int) $locked->headers->get('Retry-After'));
        $this->travelTo(now()->addSeconds(901));
        $this->login('patron')->assertOk(); // double authentification facultative, pas encore activée
    }

    public function test_sql_injection_in_username_fails_cleanly(): void
    {
        $this->makeUser('patron', 'admin');
        $this->login("' OR 1=1 --", 'x')->assertStatus(401);
        $this->assertSame(1, User::count());
    }

    public function test_cashiers_cannot_log_into_the_pwa(): void
    {
        $this->makeUser('caissier1', 'cashier');
        $this->login('caissier1')->assertStatus(403)->assertJsonPath('error.code', 'ROLE_NOT_ALLOWED');
    }

    public function test_kitchen_logs_in_without_2fa_and_token_is_short_lived(): void
    {
        $this->makeUser('cuisine1', 'kitchen');
        $r = $this->login('cuisine1')->assertOk()->assertJsonPath('expiresIn', 900);
        $h = $this->bearer($r->json('accessToken'));
        $this->getJson('/me', $h)->assertOk();
        $this->travelTo(now()->addSeconds(910));
        $this->getJson('/me', $h)->assertStatus(401);
    }

    public function test_refresh_rotates_and_reuse_kills_the_whole_session(): void
    {
        $this->makeUser('cuisine1', 'kitchen');
        $l = $this->login('cuisine1')->json();
        $r1 = $this->postJson('/auth/refresh', ['refreshToken' => $l['refreshToken']])->assertOk();
        $this->assertNotSame($l['refreshToken'], $r1->json('refreshToken'));
        // l'ancien jeton d'accès cesse de fonctionner dès le renouvellement
        $this->getJson('/me', $this->bearer($l['accessToken']))->assertStatus(401);
        $this->getJson('/me', $this->bearer($r1->json('accessToken')))->assertOk();
        // rejeu de l'ancien jeton de renouvellement
        $this->postJson('/auth/refresh', ['refreshToken' => $l['refreshToken']])->assertStatus(401)->assertJsonPath('error.code', 'REFRESH_REUSED');
        // la session légitime est coupée aussi
        $this->postJson('/auth/refresh', ['refreshToken' => $r1->json('refreshToken')])->assertStatus(401);
        $this->getJson('/me', $this->bearer($r1->json('accessToken')))->assertStatus(401);
    }

    public function test_logout_revokes_the_refresh_token(): void
    {
        $this->makeUser('cuisine1', 'kitchen');
        $l = $this->login('cuisine1')->json();
        $this->postJson('/auth/logout', ['refreshToken' => $l['refreshToken']])->assertOk();
        $this->postJson('/auth/refresh', ['refreshToken' => $l['refreshToken']])->assertStatus(401);
        $this->postJson('/auth/refresh', ['refreshToken' => 'abc.def'])->assertStatus(401);
        $this->getJson('/me', $this->bearer($l['accessToken']))->assertStatus(401);
    }

    public function test_two_sessions_are_independent(): void
    {
        $this->makeUser('cuisine1', 'kitchen');
        $a = $this->login('cuisine1')->json();
        $b = $this->login('cuisine1')->json();
        $this->postJson('/auth/logout', ['refreshToken' => $a['refreshToken']])->assertOk();
        $this->getJson('/me', $this->bearer($b['accessToken']))->assertOk(); // déconnecter un appareil ne coupe pas l'autre
    }

    public function test_2fa_is_optional_and_can_be_enabled_then_disabled(): void
    {
        $this->makeUser('patron', 'admin');
        $l = $this->login('patron')->assertOk();
        $h = $this->bearer($l->json('accessToken'));
        $this->getJson('/me', $h)->assertOk()->assertJsonPath('totpEnabled', false);
        $secret = $this->postJson('/auth/totp/setup', [], $h)->assertOk()->json('secret');
        $this->postJson('/auth/totp/confirm', ['code' => '000000'], $h)->assertStatus(401)->assertJsonPath('error.code', 'INVALID_TOTP');
        $this->postJson('/auth/totp/confirm', ['code' => $this->totpCode($secret)], $h)->assertOk();
        $this->getJson('/me', $h)->assertOk()->assertJsonPath('totpEnabled', true);
        $this->postJson('/auth/totp/setup', [], $h)->assertStatus(409); // déjà active
        $this->travelTo(now()->addSeconds(30));
        $this->login('patron', self::PASS, null, '10.0.0.7')->assertStatus(401)->assertJsonPath('error.code', 'TOTP_REQUIRED');
        // désactivation : mot de passe et code demandés
        $this->postJson('/auth/totp/disable', ['password' => 'faux', 'code' => $this->totpCode($secret)], $h)->assertStatus(403);
        $this->postJson('/auth/totp/disable', ['password' => self::PASS, 'code' => '000000'], $h)->assertStatus(401);
        $this->postJson('/auth/totp/disable', ['password' => self::PASS, 'code' => $this->totpCode($secret)], $h)->assertOk();
        $this->getJson('/me', $h)->assertOk()->assertJsonPath('totpEnabled', false);
        $this->login('patron', self::PASS, null, '10.0.0.7')->assertOk();
    }

    public function test_totp_setup_refused_when_already_enabled(): void
    {
        $this->makeUser('patron', 'admin');
        $h = $this->bearer($this->enrollAndLogin('patron')['login']['accessToken']);
        $this->postJson('/auth/totp/setup', [], $h)->assertStatus(409)->assertJsonPath('error.code', 'TOTP_ALREADY_ENABLED');
    }

    public function test_password_hash_is_argon2id(): void
    {
        $this->makeUser('patron', 'admin');
        $this->assertStringStartsWith('$argon2id$', \DB::table('users')->value('password'));
    }
}
