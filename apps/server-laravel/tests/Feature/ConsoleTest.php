<?php

namespace Tests\Feature;

use App\Models\PairingCode;
use App\Models\RefreshToken;
use App\Models\User;
use Tests\TestCase;

class ConsoleTest extends TestCase
{
    public function test_install_creates_the_first_admin_and_refuses_a_second_run(): void
    {
        $this->artisan('fastfood:install', ['--admin-user' => 'patron', '--admin-pass' => self::PASS])->assertSuccessful();
        $this->assertSame(['admin'], User::pluck('role')->map->value->all());
        $this->artisan('fastfood:install', ['--admin-user' => 'autre', '--admin-pass' => self::PASS])->assertFailed();
        $this->assertSame(1, User::count());
    }

    public function test_install_rejects_weak_password_and_leaves_no_account(): void
    {
        $this->artisan('fastfood:install', ['--admin-user' => 'patron', '--admin-pass' => 'faible'])->assertFailed();
        $this->assertSame(0, User::count());
    }

    public function test_reset_totp_is_the_emergency_recovery_path(): void
    {
        $this->makeUser('patron', 'admin');
        $r = $this->enrollAndLogin('patron');
        $this->artisan('fastfood:reset-totp', ['username' => 'patron'])->assertSuccessful();
        $this->getJson('/me', $this->bearer($r['login']['accessToken']))->assertStatus(401);
        $this->login('patron')->assertOk(); // 2FA retirée : le mot de passe suffit
        $this->artisan('fastfood:reset-totp', ['username' => 'inconnu'])->assertFailed();
    }

    public function test_create_user_command(): void
    {
        $this->artisan('fastfood:create-user', ['username' => 'gerant', 'role' => 'manager', '--pass' => self::PASS])->assertSuccessful();
        $this->artisan('fastfood:create-user', ['username' => 'gerant', 'role' => 'manager', '--pass' => self::PASS])->assertFailed();
        $this->artisan('fastfood:create-user', ['username' => 'bob', 'role' => 'roi', '--pass' => self::PASS])->assertFailed();
    }

    public function test_check_command_passes_on_a_working_setup(): void
    {
        $this->artisan('fastfood:check')->assertSuccessful();
    }

    public function test_prune_removes_only_what_expired_more_than_a_day_ago(): void
    {
        $this->makeUser('cuisine1', 'kitchen');
        $this->login('cuisine1');
        $old = RefreshToken::first();
        $old->forceFill(['expires_at' => now()->subDays(2)])->save();
        $fresh = $this->login('cuisine1')->json('refreshToken');
        PairingCode::create(['code_hash' => hash('sha256', 'A'), 'kind' => 'pos', 'created_by' => 'x', 'expires_at' => now()->subDays(3)]);
        PairingCode::create(['code_hash' => hash('sha256', 'B'), 'kind' => 'pos', 'created_by' => 'x', 'expires_at' => now()->addMinutes(5)]);
        $this->artisan('fastfood:prune')->assertSuccessful();
        $this->assertSame(1, RefreshToken::count());
        $this->assertSame(1, PairingCode::count());
        $this->postJson('/auth/refresh', ['refreshToken' => $fresh])->assertOk();
    }

    public function test_pairing_code_command_gives_a_usable_single_use_code(): void
    {
        $this->artisan('fastfood:pairing-code pos')->assertFailed(); // aucun administrateur
        $this->adminHeaders();
        \Illuminate\Support\Facades\Artisan::call('fastfood:pairing-code', ['kind' => 'pos']);
        $code = trim(explode("\n", trim(\Illuminate\Support\Facades\Artisan::output()))[0]);
        $this->assertMatchesRegularExpression('/^[A-HJKMNP-Z2-9]{8}$/', $code);
        $this->postJson('/devices/pair', ['code' => $code, 'name' => 'Caisse'])->assertCreated();
        $this->postJson('/devices/pair', ['code' => $code, 'name' => 'Pirate'])->assertStatus(403);
        $this->artisan('fastfood:pairing-code frigo')->assertFailed();
    }
}
