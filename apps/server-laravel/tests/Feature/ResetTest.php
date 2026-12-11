<?php

namespace Tests\Feature;

use Illuminate\Support\Facades\DB;
use Tests\TestCase;

class ResetTest extends TestCase
{
    public function test_the_admin_wipes_the_trial_data_but_keeps_the_accounts_the_menu_and_the_settings(): void
    {
        \Illuminate\Support\Facades\Storage::fake('local');
        $admin = $this->adminHeaders();
        $d = $this->pairedDevice('pos', $admin);
        // activité d'essai : menu + ventes/stock poussés par la caisse, un fournisseur et un achat en ligne, un manager
        $this->postJson('/sync/push', ['ops' => [
            $this->op('cat-1', 'catalog_category', json_encode(['value' => ['id' => 'c', 'name' => 'Burgers', 'parentId' => null, 'sort' => 0]])),
            $this->op('sale-1', 'payment'),
            $this->op('st-1', 'stock_event'),
        ]], $d['headers'])->assertOk();
        $sup = $this->postJson('/admin/suppliers', ['name' => 'Grossiste', 'paymentTerms' => 'cash'], $admin)->assertCreated()->json('id');
        \Illuminate\Support\Facades\Storage::disk('local')->put('backups/'.$d['id'].'/ancienne.db', 'x'); // copie de sauvegarde de la caisse
        $this->makeUser('fatou', 'manager');
        $this->putJson('/admin/config', ['settings' => ['establishment' => ['name' => 'Chez Test']]], $admin)->assertOk();

        // réservé à l'administrateur, mot de passe et mot de confirmation exigés
        $this->travelTo(now()->addSeconds(30));
        $mgr = $this->bearer($this->enrollAndLogin('fatou', self::PASS, '10.0.0.9')['login']['accessToken']);
        $this->postJson('/admin/reset', ['password' => self::PASS, 'confirm' => 'REMISE A ZERO'], $mgr)->assertStatus(403);
        $this->app['auth']->forgetGuards();
        $this->postJson('/admin/reset', ['password' => 'faux', 'confirm' => 'REMISE A ZERO'], $admin)->assertStatus(403)->assertJsonPath('error.code', 'WRONG_PASSWORD');
        $this->postJson('/admin/reset', ['password' => self::PASS, 'confirm' => 'oui'], $admin)->assertStatus(400)->assertJsonPath('error.code', 'CONFIRM_REQUIRED');
        $this->assertSame(1, DB::table('suppliers')->count()); // rien n'a bougé

        $this->postJson('/admin/reset', ['password' => self::PASS, 'confirm' => 'REMISE A ZERO', 'keepMenu' => true], $admin)->assertOk();

        // gardés : tous les comptes (l'admin reste connecté), le menu, les réglages
        $this->getJson('/me', $admin)->assertOk();
        $this->assertEqualsCanonicalizing(['patron', 'fatou'], DB::table('users')->pluck('username')->all());
        $this->assertSame(['catalog_category'], DB::table('sync_ops')->pluck('op_type')->all());
        $this->assertSame(['Burgers'], array_column($this->getJson('/admin/catalog', $admin)->assertOk()->json('categories'), 'name'));
        $this->assertSame('Chez Test', $this->getJson('/admin/config', $admin)->assertOk()->json('settings.establishment.name'));
        // effacés : fournisseurs, appareils (la caisse doit être réinstallée), journal sauf la remise à zéro
        $this->assertSame(0, DB::table('suppliers')->count());
        $this->getJson("/admin/suppliers/{$sup}/ledger", $admin)->assertStatus(404);
        $this->assertSame(0, DB::table('devices')->count());
        $this->assertSame([], \Illuminate\Support\Facades\Storage::disk('local')->allFiles('backups')); // pas de restauration de l'ancienne activité
        $this->getJson('/sync/commands', $d['headers'])->assertStatus(401);
        $this->assertSame(['reset.done'], DB::table('audit_logs')->pluck('action')->all());
    }

    public function test_by_default_the_reset_also_removes_the_menu(): void
    {
        $admin = $this->adminHeaders();
        $d = $this->pairedDevice('pos', $admin);
        $this->postJson('/sync/push', ['ops' => [
            $this->op('cat-1', 'catalog_category', json_encode(['value' => ['id' => 'c', 'name' => 'Burgers', 'parentId' => null, 'sort' => 0]])),
            $this->op('sale-1', 'payment'),
        ]], $d['headers'])->assertOk();
        $this->assertSame(['Burgers'], array_column($this->getJson('/admin/catalog', $admin)->json('categories'), 'name'));
        $this->postJson('/admin/reset', ['password' => self::PASS, 'confirm' => 'REMISE A ZERO'], $admin)->assertOk();
        $this->assertSame(0, DB::table('sync_ops')->count());
        $this->assertSame([], $this->getJson('/admin/catalog', $admin)->assertOk()->json('categories'));
        $this->assertSame(['patron'], DB::table('users')->pluck('username')->all()); // seul compte existant : gardé
    }
}
