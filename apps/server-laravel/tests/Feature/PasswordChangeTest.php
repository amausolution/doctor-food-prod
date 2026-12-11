<?php

namespace Tests\Feature;

use Tests\TestCase;

class PasswordChangeTest extends TestCase
{
    public function test_the_admin_changes_his_own_password_and_other_sessions_are_closed(): void
    {
        $this->makeUser('patron', 'admin');
        $e = $this->enrollAndLogin('patron');
        $mine = $this->bearer($e['login']['accessToken']);
        // une deuxième session (autre appareil)
        $this->travelTo(now()->addSeconds(30));
        $other = $this->login('patron', self::PASS, $this->totpCode($e['secret']), '10.0.0.2')->assertOk()->json();
        $this->getJson('/me', $this->bearer($other['accessToken']))->assertOk();

        $change = fn (array $b) => $this->postJson('/auth/password', $b, $mine);
        $this->postJson('/auth/password', ['currentPassword' => self::PASS, 'newPassword' => 'Nouveau-mot-de-passe-77'])->assertStatus(401);
        $change(['currentPassword' => 'faux', 'newPassword' => 'Nouveau-mot-de-passe-77'])->assertStatus(403)->assertJsonPath('error.code', 'WRONG_PASSWORD');
        $change(['currentPassword' => self::PASS, 'newPassword' => 'court1'])->assertStatus(422)->assertJsonPath('error.code', 'WEAK_PASSWORD');
        $change(['currentPassword' => self::PASS, 'newPassword' => self::PASS])->assertStatus(422)->assertJsonPath('error.code', 'SAME_PASSWORD');
        $change(['currentPassword' => self::PASS, 'newPassword' => 'Nouveau-mot-de-passe-77'])->assertOk();

        // la session en cours continue ; l'autre appareil doit se reconnecter
        $this->getJson('/me', $mine)->assertOk();
        $this->app['auth']->forgetGuards();
        $this->getJson('/me', $this->bearer($other['accessToken']))->assertStatus(401);
        $this->postJson('/auth/refresh', ['refreshToken' => $other['refreshToken']])->assertStatus(401);
        // l'ancien mot de passe ne marche plus, le nouveau si
        $this->login('patron', self::PASS, null, '10.0.0.3')->assertStatus(401);
        $this->travelTo(now()->addSeconds(30));
        $this->login('patron', 'Nouveau-mot-de-passe-77', $this->totpCode($e['secret']), '10.0.0.3')->assertOk();
    }

    public function test_the_two_factor_qr_code_can_be_shown_again_for_a_new_phone_after_typing_the_password(): void
    {
        $this->makeUser('patron', 'admin');
        $e = $this->enrollAndLogin('patron');
        $h = $this->bearer($e['login']['accessToken']);
        $this->postJson('/auth/totp/show', ['password' => self::PASS])->assertStatus(401);
        $this->postJson('/auth/totp/show', ['password' => 'faux'], $h)->assertStatus(403)->assertJsonPath('error.code', 'WRONG_PASSWORD');
        $r = $this->postJson('/auth/totp/show', ['password' => self::PASS], $h)->assertOk();
        // même clé : l'ancien téléphone continue de fonctionner, le nouveau donne les mêmes codes
        $this->assertSame($e['secret'], $r->json('secret'));
        $this->assertStringStartsWith('otpauth://totp/', $r->json('uri'));
        $this->travelTo(now()->addSeconds(30));
        $this->login('patron', self::PASS, $this->totpCode($r->json('secret')), '10.0.0.4')->assertOk();
    }

    public function test_the_admin_changes_his_own_username_with_his_password(): void
    {
        $this->makeUser('patron', 'admin');
        $this->makeUser('fatou', 'manager');
        $e = $this->enrollAndLogin('patron');
        $h = $this->bearer($e['login']['accessToken']);
        $this->postJson('/auth/username', ['password' => 'faux', 'username' => 'chef'], $h)->assertStatus(403)->assertJsonPath('error.code', 'WRONG_PASSWORD');
        $this->postJson('/auth/username', ['password' => self::PASS, 'username' => 'x'], $h)->assertStatus(422)->assertJsonPath('error.code', 'INVALID_USERNAME');
        $this->postJson('/auth/username', ['password' => self::PASS, 'username' => 'Fatou'], $h)->assertStatus(409)->assertJsonPath('error.code', 'USERNAME_TAKEN');
        $this->postJson('/auth/username', ['password' => self::PASS, 'username' => ' Chef.Resto '], $h)->assertOk()->assertJsonPath('username', 'chef.resto');
        $this->getJson('/me', $h)->assertOk(); // la session continue
        // connexion avec le nouvel identifiant, plus avec l'ancien
        $this->travelTo(now()->addSeconds(30));
        $this->login('patron', self::PASS, $this->totpCode($e['secret']), '10.0.0.5')->assertStatus(401);
        $this->login('chef.resto', self::PASS, $this->totpCode($e['secret']), '10.0.0.5')->assertOk();
    }

    public function test_the_admin_renews_his_2fa_key_old_phone_stops_working(): void
    {
        $this->makeUser('patron', 'admin');
        $e = $this->enrollAndLogin('patron');
        $h = $this->bearer($e['login']['accessToken']);
        $other = $this->enrollLoginAgain('patron', $e['secret']);
        $this->postJson('/auth/totp/renew', ['password' => 'faux'], $h)->assertStatus(403)->assertJsonPath('error.code', 'WRONG_PASSWORD');
        $r = $this->postJson('/auth/totp/renew', ['password' => self::PASS], $h)->assertOk();
        $this->assertNotSame($e['secret'], $r->json('secret'));
        $this->app['auth']->forgetGuards();
        $this->getJson('/me', $h)->assertOk(); // cette session continue
        $this->getJson('/me', $this->bearer($other))->assertStatus(401); // les autres sont fermées
        $this->postJson('/auth/totp/confirm', ['code' => $this->totpCode($r->json('secret'))], $h)->assertOk();
        // l'ancienne clé ne donne plus de code valide, la nouvelle oui
        $this->travelTo(now()->addSeconds(30));
        $this->login('patron', self::PASS, $this->totpCode($e['secret']), '10.0.0.6')->assertStatus(401);
        $this->travelTo(now()->addSeconds(30));
        $this->login('patron', self::PASS, $this->totpCode($r->json('secret')), '10.0.0.6')->assertOk();
    }

    private function enrollLoginAgain(string $user, string $secret): string
    {
        $this->travelTo(now()->addSeconds(30));

        return (string) $this->login($user, self::PASS, $this->totpCode($secret), '10.0.0.8')->assertOk()->json('accessToken');
    }
}
