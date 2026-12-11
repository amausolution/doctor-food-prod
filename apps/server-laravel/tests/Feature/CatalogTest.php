<?php

namespace Tests\Feature;

use Tests\TestCase;

class CatalogTest extends TestCase
{
    private function push(array $d, string $type, string $entity, string $id, array $value, string $hlc): void
    {
        $op = ['idempotencyKey' => $type.':'.$id.':'.$hlc, 'opType' => $type, 'entity' => $entity, 'entityId' => $id, 'payload' => json_encode(['value' => $value]), 'hlc' => $hlc, 'createdAt' => '2026-03-10T08:00:00Z'];
        $this->postJson('/sync/push', ['ops' => [$op]], $d['headers'])->assertOk()->assertJsonPath('results.0.status', 'accepted');
    }

    public function test_the_manager_builds_the_menu_and_stock_online_and_the_register_receives_it_with_the_latest_change_winning(): void
    {
        \Illuminate\Support\Facades\Storage::fake('local');
        $admin = $this->adminHeaders();
        $d = $this->pairedDevice('pos', $admin);
        $h = fn (int $wall) => sprintf('%015d-00000-posA', $wall);

        // la caisse a déjà envoyé son menu et un article de stock ; le serveur en reconstitue l'état courant
        $this->push($d, 'catalog_category', 'category', 'burgers', ['id' => 'burgers', 'name' => 'Burgers', 'parentId' => null, 'sort' => 1, 'defaults' => []], $h(1_700_000_000_000));
        $this->push($d, 'stock_item', 'stock_item', 'pain', ['id' => 'pain', 'name' => 'Pain', 'kind' => 'ingredient', 'baseUnit' => 'pc', 'purchaseUnitFactor' => 1, 'minQty' => 0, 'targetQty' => null, 'blockWhenOut' => false, 'active' => true], $h(1_700_000_000_001));
        $cat = $this->getJson('/admin/catalog', $admin)->assertOk();
        $this->assertSame(['burgers'], array_column($cat->json('categories'), 'id'));
        $this->assertSame(['pain'], array_column($cat->json('stockItems'), 'id'));

        // le gérant crée un article de stock, une recette et un produit EN LIGNE
        $stock = ['id' => 'sauce', 'name' => 'Sauce maison', 'kind' => 'ingredient', 'baseUnit' => 'ml', 'minQty' => 500, 'purchaseUnitFactor' => 1000, 'purchaseUnitName' => 'Bidon'];
        $this->putJson('/admin/catalog/stock-items/sauce', ['value' => $stock], $admin)->assertOk();
        $this->putJson('/admin/catalog/stock-items/sauce2', ['value' => ['id' => 'sauce2'] + $stock], $admin)->assertStatus(409)->assertJsonPath('error.code', 'DUPLICATE');
        $item = ['id' => 'classic', 'name' => 'Classic', 'type' => 'prepared', 'family' => 'food', 'categoryId' => 'burgers', 'price' => 2500, 'status' => 'active', 'channels' => ['counter', 'phone'], 'recipeId' => 'r-classic', 'inconnu' => 'x'];
        $recipe = ['id' => 'r-classic', 'portions' => 1, 'lines' => [['stockItemId' => 'pain', 'qty' => 1], ['stockItemId' => 'sauce', 'qty' => 20]]];
        $this->putJson('/admin/catalog/items/classic', ['value' => $item, 'recipes' => [$recipe]], $admin)->assertOk();

        // refus : prix non entier, catégorie inconnue, identifiant différent de l'adresse
        $this->putJson('/admin/catalog/items/classic', ['value' => ['price' => 12.5] + $item], $admin)->assertStatus(400);
        $this->putJson('/admin/catalog/items/classic', ['value' => ['categoryId' => 'nulle-part'] + $item], $admin)->assertStatus(400);
        $this->putJson('/admin/catalog/items/autre', ['value' => $item], $admin)->assertStatus(400);

        // la caisse les récupère à sa synchronisation (champ inconnu supprimé)
        $pull = $this->getJson('/sync/pull?cursor=0', $d['headers'])->assertOk();
        $byType = collect($pull->json('ops'))->groupBy('opType');
        $this->assertCount(1, $byType['catalog_item']);
        $got = json_decode($byType['catalog_item'][0]['payload'], true)['value'];
        $this->assertSame(2500, $got['price']);
        $this->assertArrayNotHasKey('inconnu', $got);
        $this->assertMatchesRegularExpression('/^\d{15}-\d{5}-web$/', $byType['catalog_item'][0]['hlc']);
        $this->assertSame(['sauce'], $byType['stock_item']->pluck('entityId')->all()); // « pain » vient de la caisse elle-même : elle ne le reçoit pas en retour
        $this->assertSame(['r-classic'], $byType['recipe']->pluck('entityId')->all());
    }

    public function test_a_price_change_online_beats_the_older_one_and_an_item_in_stock_or_in_use_cannot_be_removed(): void
    {
        \Illuminate\Support\Facades\Storage::fake('local');
        $admin = $this->adminHeaders();
        $d = $this->pairedDevice('pos', $admin);
        $far = sprintf('%015d-00000-posA', (int) (microtime(true) * 1000) + 120_000); // horloge de la caisse en avance

        $this->push($d, 'catalog_category', 'category', 'c', ['id' => 'c', 'name' => 'Boissons', 'parentId' => null, 'sort' => 0], sprintf('%015d-00000-posA', 1_700_000_000_000));
        $item = ['id' => 'coca', 'name' => 'Coca', 'type' => 'resold', 'family' => 'drink', 'categoryId' => 'c', 'price' => 500, 'status' => 'active', 'channels' => ['counter']];
        $this->push($d, 'catalog_item', 'item', 'coca', $item, $far);
        // le changement en ligne suit TOUJOURS la dernière version connue : il l'emporte même si la caisse avait une horloge en avance
        $this->putJson('/admin/catalog/items/coca', ['value' => ['price' => 600] + $item], $admin)->assertOk();
        $cur = collect($this->getJson('/admin/catalog', $admin)->json('items'))->firstWhere('id', 'coca');
        $this->assertSame(600, $cur['price']);

        // article de stock avec du stock : retrait refusé ; à zéro et libre : accepté
        $st = ['id' => 'cola', 'name' => 'Cola', 'kind' => 'resold', 'baseUnit' => 'pc', 'purchaseUnitFactor' => 1, 'minQty' => 0, 'blockWhenOut' => false, 'active' => true];
        $this->putJson('/admin/catalog/stock-items/cola', ['value' => $st], $admin)->assertOk();
        $ev = fn (string $id, int $qty) => $this->postJson('/sync/push', ['ops' => [['idempotencyKey' => 'stock:'.$id, 'opType' => 'stock_event', 'entity' => 'stock_item', 'entityId' => 'cola', 'payload' => json_encode(['id' => $id, 'itemId' => 'cola', 'qty' => $qty]), 'hlc' => sprintf('%015d-00000-posA', 1_700_000_000_100), 'createdAt' => '2026-03-10T08:00:00Z']]], $d['headers'])->assertOk();
        $ev('e1', 24);
        $this->putJson('/admin/catalog/stock-items/cola', ['value' => ['active' => false] + $st], $admin)->assertStatus(409)->assertJsonPath('error.code', 'STOCK_NOT_EMPTY');
        $this->putJson('/admin/catalog/stock-items/cola', ['value' => ['baseUnit' => 'g'] + $st], $admin)->assertStatus(409)->assertJsonPath('error.code', 'UNIT_LOCKED');
        $ev('e2', -24);
        $this->putJson('/admin/catalog/stock-items/cola', ['value' => ['active' => false] + $st], $admin)->assertOk();
        $this->assertFalse(collect($this->getJson('/admin/catalog', $admin)->json('stockItems'))->firstWhere('id', 'cola')['active']);

        // réservé à l'administrateur et au gérant
        $this->getJson('/admin/catalog')->assertStatus(401);
    }

    public function test_a_recipe_from_the_menu_screen_needs_no_portions_and_a_missing_quantity_is_explained(): void
    {
        $admin = $this->adminHeaders();
        $this->putJson('/admin/catalog/categories/burgers', ['value' => ['id' => 'burgers', 'name' => 'Burgers', 'parentId' => null, 'sort' => 1]], $admin)->assertOk();
        $this->putJson('/admin/catalog/stock-items/pain', ['value' => ['id' => 'pain', 'name' => 'Pain', 'kind' => 'ingredient', 'baseUnit' => 'pc', 'minQty' => 0]], $admin)->assertOk();
        $item = ['id' => 'classic', 'name' => 'Classic', 'type' => 'prepared', 'family' => 'food', 'categoryId' => 'burgers', 'price' => 2500, 'status' => 'active', 'channels' => ['counter'], 'recipeId' => 'r-classic'];
        // l'écran Menu n'envoie pas « portions » : 1 par défaut, comme à la caisse
        $this->putJson('/admin/catalog/items/classic', ['value' => $item, 'recipes' => [['id' => 'r-classic', 'lines' => [['stockItemId' => 'pain', 'qty' => 1, 'critical' => true]]]]], $admin)->assertOk();
        $r = collect($this->getJson('/admin/catalog', $admin)->json('recipes'))->firstWhere('id', 'r-classic');
        $this->assertSame([1, [['stockItemId' => 'pain', 'qty' => 1, 'critical' => true]]], [$r['portions'], $r['lines']]);
        $this->putJson('/admin/catalog/items/classic', ['value' => $item, 'recipes' => [['id' => 'r-classic', 'lines' => [['stockItemId' => 'pain', 'qty' => 0]]]]], $admin)
            ->assertStatus(400)->assertJsonPath('error.message', 'Recette : quantité de « Pain » manquante ou invalide (nombre entier, au moins 1)');
    }
}
