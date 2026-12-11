<?php

namespace Tests;

use App\Models\Device;
use App\Services\AuthService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Foundation\Testing\TestCase as BaseTestCase;
use Illuminate\Testing\TestResponse;
use PragmaRX\Google2FA\Google2FA;

abstract class TestCase extends BaseTestCase
{
    use RefreshDatabase;

    protected const PASS = 'Cheval-agrafe-batterie-42';

    protected function setUp(): void
    {
        parent::setUp();
        // Les tests figent l'heure : les fenêtres de 30 s du TOTP et les expirations deviennent déterministes.
        $this->travelTo(now()->startOfMinute()->addSeconds(10));
    }

    /**
     * En production chaque requête est isolée ; dans un test, Laravel garde l'utilisateur de la requête précédente.
     * On oublie les gardes avant chaque appel pour que chaque requête s'authentifie uniquement par ses en-têtes.
     */
    public function call($method, $uri, $parameters = [], $cookies = [], $files = [], $server = [], $content = null)
    {
        $this->app['auth']->forgetGuards();

        return parent::call($method, $uri, $parameters, $cookies, $files, $server, $content);
    }

    protected function totpCode(string $secret, int $offsetSteps = 0): string
    {
        return app(Google2FA::class)->oathTotp($secret, intdiv(now()->getTimestamp(), 30) + $offsetSteps);
    }

    protected function makeUser(string $username, string $role, string $password = self::PASS): void
    {
        app(AuthService::class)->createUser($username, ucfirst($username), $role, $password, 'test');
    }

    /** @return array<string,string> */
    protected function bearer(string $token): array
    {
        return ['Authorization' => 'Bearer '.$token];
    }

    protected function ip(string $ip): static
    {
        return $this->withServerVariables(['REMOTE_ADDR' => $ip]);
    }

    protected function login(string $user, string $pass = self::PASS, ?string $totp = null, string $ip = '10.0.0.1'): TestResponse
    {
        return $this->ip($ip)->postJson('/auth/login', array_filter(['username' => $user, 'password' => $pass, 'totp' => $totp], fn ($v) => $v !== null));
    }

    /**
     * Active la 2FA d'un compte admin/manager puis le connecte.
     *
     * @return array{secret:string,login:array<string,mixed>}
     */
    protected function enrollAndLogin(string $user, string $pass = self::PASS, string $ip = '10.0.0.1'): array
    {
        // double authentification facultative : on se connecte, puis on l'active depuis « Mon compte »
        $r = $this->login($user, $pass, null, $ip);
        $r->assertOk();
        $setup = $this->bearer($r->json('accessToken'));
        $s = $this->postJson('/auth/totp/setup', [], $setup);
        $s->assertOk();
        $secret = $s->json('secret');
        $this->postJson('/auth/totp/confirm', ['code' => $this->totpCode($secret)], $setup)->assertOk();
        $this->postJson('/auth/logout', ['refreshToken' => $r->json('refreshToken')])->assertOk(); // session d'activation fermée
        $this->travelTo(now()->addSeconds(30)); // le pas de confirmation ne peut pas être rejoué
        $l = $this->login($user, $pass, $this->totpCode($secret), $ip);
        $l->assertOk();

        return ['secret' => $secret, 'login' => $l->json()];
    }

    /** Administrateur « patron » connecté (2FA activée). @return array<string,string> en-têtes */
    protected function adminHeaders(): array
    {
        $this->makeUser('patron', 'admin');

        return $this->bearer($this->enrollAndLogin('patron')['login']['accessToken']);
    }

    /** @return array{id:string,headers:array<string,string>} */
    protected function pairedDevice(string $kind = 'pos', ?array $admin = null): array
    {
        $admin ??= $this->adminHeaders();
        $code = $this->postJson('/admin/devices/pairing-code', ['kind' => $kind], $admin)->assertCreated()->json('code');
        $p = $this->postJson('/devices/pair', ['code' => $code, 'name' => 'Caisse 1'])->assertCreated();

        return ['id' => $p->json('deviceId'), 'headers' => ['Authorization' => 'Device '.$p->json('deviceId').'.'.$p->json('deviceKey')], 'admin' => $admin];
    }

    protected function op(string $key, string $type = 'stock_event', string $payload = '{"v":1}', ?string $hlc = '000000000000001-00000-A'): array
    {
        return ['idempotencyKey' => $key, 'opType' => $type, 'entity' => 'stock_item', 'entityId' => 'bread', 'payload' => $payload, 'hlc' => $hlc, 'createdAt' => '2026-03-10T08:00:00Z'];
    }
}
