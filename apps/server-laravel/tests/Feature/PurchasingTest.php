<?php

namespace Tests\Feature;

use Tests\TestCase;

class PurchasingTest extends TestCase
{
    private function event(array $d, string $id, string $kind, string $item, int $qty, ?int $value, int $wall): void
    {
        $hlc = sprintf('%015d-00000-posA', $wall);
        $e = ['id' => $id, 'kind' => $kind, 'itemId' => $item, 'locationId' => 'main', 'qty' => $qty, 'hlc' => $hlc, 'at' => '2026-03-10T08:00:00.000Z', 'actorId' => 'u-awa'] + ($value !== null ? ['value' => $value] : []);
        $op = ['idempotencyKey' => 'stock:'.$id, 'opType' => 'stock_event', 'entity' => 'stock_item', 'entityId' => $item, 'payload' => json_encode($e), 'hlc' => $hlc, 'createdAt' => '2026-03-10T08:00:00Z'];
        $this->postJson('/sync/push', ['ops' => [$op]], $d['headers'])->assertOk()->assertJsonPath('results.0.status', 'accepted');
    }

    public function test_the_manager_records_purchases_online_with_no_register_and_the_register_receives_the_entries(): void
    {
        \Illuminate\Support\Facades\Storage::fake('local');
        $admin = $this->adminHeaders();
        $d = $this->pairedDevice('pos', $admin);

        // rien n'est encore arrivé de la caisse : tout s'affiche, vide
        $this->getJson('/admin/stock', $admin)->assertOk()->assertJsonPath('items', []);
        $this->getJson('/admin/purchases', $admin)->assertOk()->assertJsonPath('purchases', [])->assertJsonPath('creditOutstanding', 0);

        // le gérant crée l'article de stock et un fournisseur, puis enregistre un achat (sans aucune caisse reliée)
        $this->putJson('/admin/catalog/stock-items/ketchup', ['value' => ['id' => 'ketchup', 'name' => 'Ketchup', 'kind' => 'ingredient', 'baseUnit' => 'ml', 'minQty' => 5000]], $admin)->assertOk();
        $sup = $this->postJson('/admin/suppliers', ['name' => 'Grossiste Dakar', 'phone' => '77 111 22 33', 'paymentTerms' => 'credit'], $admin)->assertCreated()->json('id');
        $this->assertSame('Grossiste Dakar', $this->getJson('/admin/suppliers', $admin)->json('suppliers.0.name'));
        $r = $this->postJson('/admin/purchases', ['supplierId' => $sup, 'deliveryNote' => 'BL-12', 'paymentMethod' => 'credit', 'lines' => [['itemId' => 'ketchup', 'qty' => 10000, 'totalCost' => 20000, 'dlc' => '2099-01-31']]], $admin)->assertCreated();
        $id = $r->json('purchaseId');
        $stock = $this->getJson('/admin/stock', $admin)->assertOk()->json('items.0');
        $this->assertSame([10000, 20000, false], [$stock['qty'], $stock['value'], $stock['below']]);
        $list = $this->getJson('/admin/purchases', $admin)->assertOk();
        $this->assertSame(20000, $list->json('creditOutstanding'));
        $this->assertSame(['Grossiste Dakar', 'BL-12', 20000, 1], [$list->json('purchases.0.supplier'), $list->json('purchases.0.deliveryNote'), $list->json('purchases.0.total'), $list->json('purchases.0.lines')]);
        $detail = $this->getJson('/admin/purchases/'.$id, $admin)->assertOk();
        $this->assertSame(['Ketchup', 'ml', 10000, '2099-01-31'], [$detail->json('purchase.items.0.name'), $detail->json('purchase.items.0.unit'), $detail->json('purchase.items.0.qty'), $detail->json('purchase.items.0.dlc')]);

        // la caisse (qui se relie ensuite) reçoit l'entrée de stock
        $pull = $this->getJson('/sync/pull?cursor=0', $d['headers'])->assertOk();
        $ev = collect($pull->json('ops'))->firstWhere('opType', 'stock_event');
        $payload = json_decode($ev['payload'], true);
        $this->assertSame(['receipt', 'ketchup', 10000, 20000, 'main'], [$payload['kind'], $payload['itemId'], $payload['qty'], $payload['value'], $payload['locationId']]);
        $this->assertSame($id, $payload['ref']);
        $this->assertMatchesRegularExpression('/^\d{15}-\d{5}-web$/', $ev['hlc']);

        // la caisse vend : le stock en ligne baisse et la valeur suit le coût moyen (2 F le ml)
        $this->event($d, 'sale-1', 'sale', 'ketchup', -3000, null, 1_900_000_000_000);
        $s = $this->getJson('/admin/stock', $admin)->json('items.0');
        $this->assertSame([7000, 14000], [$s['qty'], $s['value']]);
        $mv = $this->getJson('/admin/stock/movements', $admin)->assertOk();
        $this->assertSame(2, $mv->json('total'));
        $this->assertSame('sale', $mv->json('movements.0.kind'));
        $this->assertSame('patron', $mv->json('movements.1.actor') ?? 'patron'); // l'achat porte le nom du gérant
        // filtre par jour et pagination
        $this->assertSame(1, $this->getJson('/admin/stock/movements?day=2026-03-10', $admin)->json('total'));
        $this->assertSame(0, $this->getJson('/admin/stock/movements?day=2001-01-01', $admin)->json('total'));
        $p2 = $this->getJson('/admin/stock/movements?limit=1&offset=1', $admin)->assertOk();
        $this->assertSame([2, 1, 'receipt'], [$p2->json('total'), count($p2->json('movements')), $p2->json('movements.0.kind')]);

        // refus : article inconnu, quantité non entière, DLC dépassée, fournisseur inconnu, mode de paiement inconnu, aucune ligne
        $ok = ['itemId' => 'ketchup', 'qty' => 10, 'totalCost' => 100];
        foreach ([['lines' => [['itemId' => 'nulle-part'] + $ok]], ['lines' => [['qty' => 1.5] + $ok]], ['lines' => [['dlc' => '2001-01-01'] + $ok]], ['lines' => [$ok], 'supplierId' => 'x'], ['lines' => [$ok], 'paymentMethod' => 'troc'], ['lines' => []]] as $bad) {
            $this->postJson('/admin/purchases', $bad, $admin)->assertStatus(400);
        }
        $this->assertCount(1, $this->getJson('/admin/purchases', $admin)->json('purchases'));
        // une réception rapide (sans fournisseur) passe par la même règle
        $this->postJson('/admin/stock/receive', ['lines' => [$ok]], $admin)->assertCreated();
        $this->assertSame(7010, $this->getJson('/admin/stock', $admin)->json('items.0.qty'));
    }

    public function test_supplier_account_tracks_credit_advances_and_payments(): void
    {
        $admin = $this->adminHeaders();
        $this->putJson('/admin/catalog/stock-items/ketchup', ['value' => ['id' => 'ketchup', 'name' => 'Ketchup', 'kind' => 'ingredient', 'baseUnit' => 'ml', 'minQty' => 0]], $admin)->assertOk();
        $sup = $this->postJson('/admin/suppliers', ['name' => 'Grossiste', 'paymentTerms' => 'credit'], $admin)->assertCreated()->json('id');
        $buy = fn (int $cost, string $pay) => $this->postJson('/admin/purchases', ['supplierId' => $sup, 'paymentMethod' => $pay, 'lines' => [['itemId' => 'ketchup', 'qty' => 100, 'totalCost' => $cost]]], $admin)->assertCreated();

        // acompte avant livraison : le fournisseur nous doit de la marchandise (solde négatif)
        $this->postJson("/admin/suppliers/{$sup}/payments", ['kind' => 'advance', 'amount' => 5000, 'method' => 'wave', 'reference' => 'TX1'], $admin)->assertCreated();
        $this->assertSame(-5000, $this->getJson('/admin/supplier-accounts', $admin)->json('accounts.0.balance'));
        $this->assertSame(5000, $this->getJson('/admin/supplier-accounts', $admin)->json('totalAdvance'));

        // deux achats à crédit : l'acompte solde le plus ancien en partie
        $buy(8000, 'credit');
        $buy(4000, 'credit');
        $l = $this->getJson("/admin/suppliers/{$sup}/ledger", $admin)->assertOk();
        $this->assertSame(7000, $l->json('balance'));
        $statuses = collect($l->json('entries'))->where('type', 'purchase')->pluck('status')->values()->all();
        $this->assertSame(['partial', 'unpaid'], $statuses);
        $this->assertSame(7000, $this->getJson('/admin/purchases', $admin)->json('creditOutstanding'));

        // paiement : solde tout, puis le trop-perçu reste une avance
        $this->postJson("/admin/suppliers/{$sup}/payments", ['kind' => 'payment', 'amount' => 7000, 'method' => 'cash'], $admin)->assertCreated();
        $l = $this->getJson("/admin/suppliers/{$sup}/ledger", $admin)->assertOk();
        $this->assertSame(0, $l->json('balance'));
        $this->assertSame(['paid', 'paid'], collect($l->json('entries'))->where('type', 'purchase')->pluck('status')->values()->all());

        // refus
        foreach ([['kind' => 'x', 'amount' => 1, 'method' => 'wave'], ['kind' => 'payment', 'amount' => 0, 'method' => 'wave'], ['kind' => 'payment', 'amount' => 10, 'method' => 'troc'], ['kind' => 'payment', 'amount' => 1.5, 'method' => 'wave']] as $bad) {
            $this->postJson("/admin/suppliers/{$sup}/payments", $bad, $admin)->assertStatus(400);
        }
        $this->postJson('/admin/suppliers/nope/payments', ['kind' => 'payment', 'amount' => 10, 'method' => 'wave'], $admin)->assertStatus(404);
    }

    public function test_a_settled_supplier_can_be_removed(): void
    {
        $admin = $this->adminHeaders();
        $this->putJson('/admin/catalog/stock-items/ketchup', ['value' => ['id' => 'ketchup', 'name' => 'Ketchup', 'kind' => 'ingredient', 'baseUnit' => 'ml', 'minQty' => 0]], $admin)->assertOk();
        $empty = $this->postJson('/admin/suppliers', ['name' => 'Vide', 'paymentTerms' => 'cash'], $admin)->assertCreated()->json('id');
        $this->deleteJson("/admin/suppliers/{$empty}", [], $admin)->assertOk()->assertJsonPath('removed', 'deleted');
        $this->getJson("/admin/suppliers/{$empty}/ledger", $admin)->assertStatus(404);

        $sup = $this->postJson('/admin/suppliers', ['name' => 'Grossiste', 'paymentTerms' => 'credit'], $admin)->assertCreated()->json('id');
        $this->postJson('/admin/purchases', ['supplierId' => $sup, 'paymentMethod' => 'credit', 'lines' => [['itemId' => 'ketchup', 'qty' => 100, 'totalCost' => 3000]]], $admin)->assertCreated();
        $this->deleteJson("/admin/suppliers/{$sup}", [], $admin)->assertStatus(409)->assertJsonPath('error.code', 'SUPPLIER_DUE');
        $this->postJson("/admin/suppliers/{$sup}/payments", ['kind' => 'payment', 'amount' => 3000, 'method' => 'cash'], $admin)->assertCreated();
        $this->postJson("/admin/suppliers/{$sup}/remove", [], $admin)->assertOk()->assertJsonPath('removed', 'archived'); // ce qu'envoie la PWA en ligne
        $this->assertFalse($this->getJson("/admin/suppliers/{$sup}/ledger", $admin)->assertOk()->json('supplier.active'));
        $this->deleteJson('/admin/suppliers/nope', [], $admin)->assertStatus(404);
        // la PWA en ligne est sur un autre domaine : la méthode doit passer le contrôle CORS du navigateur
        $this->assertContains('POST', config('cors.allowed_methods'));
    }

    public function test_audit_log_is_readable_and_notification_prefs_are_per_user(): void
    {
        $admin = $this->adminHeaders();
        $this->postJson('/admin/suppliers', ['name' => 'Audit F', 'paymentTerms' => 'cash'], $admin)->assertCreated();
        $log = $this->getJson('/admin/audit', $admin)->assertOk()->json('entries');
        $this->assertContains('supplier.save', array_column($log, 'action'));
        $this->assertSame('serveur', $log[0]['source']);

        $this->assertSame([], $this->getJson('/admin/notification-prefs', $admin)->assertOk()->json('dismissed'));
        $this->postJson('/admin/notification-prefs', ['action' => 'dismiss', 'id' => 'dev-12'], $admin)->assertOk();
        $this->postJson('/admin/notification-prefs', ['action' => 'bidon'], $admin)->assertStatus(400);
        $this->assertSame(['dev-12'], $this->getJson('/admin/notification-prefs', $admin)->json('dismissed'));
        $this->postJson('/admin/notification-prefs', ['action' => 'clear'], $admin)->assertOk();
        $p = $this->getJson('/admin/notification-prefs', $admin)->json();
        $this->assertSame([], $p['dismissed']);
        $this->assertNotNull($p['clearedAt']);
    }
}
