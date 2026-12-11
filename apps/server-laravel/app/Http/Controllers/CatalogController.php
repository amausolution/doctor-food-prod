<?php

namespace App\Http\Controllers;

use App\Support\ApiException;
use App\Support\Audit;
use Illuminate\Contracts\Cache\LockTimeoutException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;

/**
 * Catalogue central : le gérant crée ICI (PWA, connexion 2FA) les catégories, produits, recettes et articles de stock.
 * Rien de nouveau à synchroniser : les changements sont écrits dans le même journal (`sync_ops`) que celui des caisses,
 * avec une horloge logique (HLC) ; chaque poste caisse les récupère à sa prochaine synchronisation et le plus récent gagne.
 * L'état courant est reconstitué à partir du journal (dernière version de chaque élément).
 */
class CatalogController extends Controller
{
    /** Origine fixe des changements faits en ligne (aucun poste caisse n'a cet identifiant). */
    public const ORIGIN = 'fa4a9ba7cd6e4f0d8a1ef4f2b1a7c001';

    private const TYPES = ['categories' => 'catalog_category', 'items' => 'catalog_item', 'recipes' => 'recipe', 'stock-items' => 'stock_item'];

    private const ITEM_TYPES = ['prepared', 'resold', 'menu', 'supplement', 'service'];

    private const FAMILIES = ['food', 'drink', 'dessert', 'side', 'menu', 'supplement', 'service'];

    private const CHANNELS = ['counter', 'phone', 'delivery'];

    private const STATUSES = ['active', 'hidden', 'out_of_stock', 'archived'];

    private const STOCK_KINDS = ['ingredient', 'resold', 'semi_finished', 'packaging'];

    private const STOCK_UNITS = ['g', 'ml', 'pc'];

    private const ITEM_EXTRA = ['channelPrices', 'vat', 'prepStation', 'tags', 'allergens', 'shortCode', 'barcode', 'composition', 'recipeId', 'stockItemId', 'variants', 'modifierGroups', 'allowedSupplements', 'slots', 'availability', 'blockWhenOut', 'deleted'];

    /** État courant : dernière version (plus grande HLC) de chaque élément du journal. @return array{categories:list<array>,items:list<array>,recipes:list<array>,stockItems:list<array>} */
    public static function current(): array
    {
        $best = [];
        foreach (DB::table('sync_ops')->whereIn('op_type', array_values(self::TYPES))->whereNotNull('hlc')->orderBy('seq')->select('op_type', 'entity_id', 'payload', 'hlc')->cursor() as $r) {
            $k = $r->op_type.'|'.$r->entity_id;
            if (! isset($best[$k]) || $best[$k][0] < $r->hlc) {
                $best[$k] = [$r->hlc, $r->op_type, $r->payload];
            }
        }
        $out = ['catalog_category' => [], 'catalog_item' => [], 'recipe' => [], 'stock_item' => []];
        foreach ($best as [, $type, $payload]) {
            $v = json_decode($payload, true)['value'] ?? null;
            if (is_array($v)) {
                $out[$type][] = $v;
            }
        }
        $byName = static fn (array $a, array $b): int => strcmp(mb_strtolower((string) ($a['name'] ?? '')), mb_strtolower((string) ($b['name'] ?? '')));
        usort($out['catalog_item'], $byName);
        usort($out['stock_item'], $byName);
        usort($out['catalog_category'], static fn (array $a, array $b): int => [$a['sort'] ?? 0, $a['name'] ?? ''] <=> [$b['sort'] ?? 0, $b['name'] ?? '']);

        return ['categories' => $out['catalog_category'], 'items' => $out['catalog_item'], 'recipes' => $out['recipe'], 'stockItems' => $out['stock_item']];
    }

    public function show(): JsonResponse
    {
        return response()->json(self::current());
    }

    public function save(Request $request, string $type, string $id): JsonResponse
    {
        if (! isset(self::TYPES[$type])) {
            throw new ApiException(404, 'NOT_FOUND', 'Type inconnu');
        }
        $b = $this->body($request);
        $value = $b['value'] ?? null;
        if (! is_array($value) || array_is_list($value) || ($value['id'] ?? null) !== $id) {
            throw new ApiException(400, 'BAD_REQUEST', '« value » invalide (identifiant différent de l\'adresse)');
        }
        $recipes = $b['recipes'] ?? [];
        if ($type !== 'items' || ! is_array($recipes) || ! array_is_list($recipes) || count($recipes) > 40) {
            $recipes = [];
        }
        $lock = Cache::lock('fastfood:sync-push', 30);
        try {
            $lock->block((int) config('fastfood.push.lock_wait', 5));
        } catch (LockTimeoutException) {
            throw new ApiException(503, 'BUSY', 'Serveur occupé, réessayez', ['Retry-After' => '2']);
        }
        try {
            DB::transaction(function () use ($type, $id, $value, $recipes, $request): void {
                $cur = self::current();
                foreach ($recipes as $r) {
                    if (! is_array($r) || ! is_string($r['id'] ?? null)) {
                        throw new ApiException(400, 'BAD_REQUEST', 'Recette invalide');
                    }
                    $this->write('recipes', $r['id'], $this->clean('recipes', $r, $cur));
                }
                $this->write($type, $id, $this->clean($type, $value, $cur));
                Audit::record($request->user()->username, 'catalog.'.$type, $id);
            });
        } finally {
            $lock->release();
        }

        return response()->json(['ok' => true]);
    }

    /** @param array<string,mixed> $v @param array<string,mixed> $cur @return array<string,mixed> */
    private function clean(string $type, array $v, array $cur): array
    {
        $bad = static fn (string $m): ApiException => new ApiException(400, 'BAD_REQUEST', $m);
        $id = $v['id'];
        if (! is_string($id) || preg_match('/^[A-Za-z0-9_-]{1,64}$/', $id) !== 1) {
            throw $bad('Identifiant invalide');
        }
        $name = isset($v['name']) && is_string($v['name']) ? trim($v['name']) : '';
        $int = static fn (mixed $x, int $min = 0, int $max = 100_000_000): bool => is_int($x) && $x >= $min && $x <= $max;
        if ($type === 'categories') {
            if ($name === '' || mb_strlen($name) > 100 || ! $int($v['sort'] ?? 0, 0, 100000)) {
                throw $bad('Catégorie : nom obligatoire (100 caractères max)');
            }
            $parent = $v['parentId'] ?? null;
            if ($parent !== null && (! is_string($parent) || $parent === $id || ! in_array($parent, array_column($cur['categories'], 'id'), true))) {
                throw $bad('Catégorie parente inconnue');
            }
            $out = ['id' => $id, 'name' => $name, 'parentId' => $parent, 'sort' => $v['sort'] ?? 0];
            if (! empty($v['archived'])) {
                $out['archived'] = true;
            }
            if (isset($v['defaults']) && is_array($v['defaults'])) {
                $out['defaults'] = array_intersect_key($v['defaults'], array_flip(['vatRateBp', 'prepStation']));
            }

            return $out;
        }
        if ($type === 'items') {
            if ($name === '' || mb_strlen($name) > 150 || ! in_array($v['type'] ?? null, self::ITEM_TYPES, true) || ! in_array($v['family'] ?? null, self::FAMILIES, true)
                || ! in_array($v['status'] ?? null, self::STATUSES, true) || ! $int($v['price'] ?? null)) {
                throw $bad('Produit : nom, type, famille, statut et prix (entier en FCFA) obligatoires');
            }
            if (! is_string($v['categoryId'] ?? null) || ! in_array($v['categoryId'], array_column($cur['categories'], 'id'), true)) {
                throw $bad('Catégorie inconnue');
            }
            $ch = $v['channels'] ?? null;
            if (! is_array($ch) || ! array_is_list($ch) || array_diff($ch, self::CHANNELS) !== []) {
                throw $bad('Canaux de vente invalides');
            }
            $out = ['id' => $id, 'name' => $name, 'type' => $v['type'], 'family' => $v['family'], 'categoryId' => $v['categoryId'], 'price' => $v['price'], 'status' => $v['status'], 'channels' => array_values(array_unique($ch))];
            foreach (self::ITEM_EXTRA as $k) {
                if (array_key_exists($k, $v) && $v[$k] !== null) {
                    $out[$k] = $v[$k];
                }
            }

            return $out;
        }
        if ($type === 'recipes') {
            // « portions » est facultatif (1 par défaut, comme à la caisse) : l'écran Menu ne l'envoie pas
            $portions = $v['portions'] ?? 1;
            if (! $int($portions, 1, 1000)) {
                throw $bad('Recette : nombre de portions entre 1 et 1000');
            }
            if (! is_array($v['lines'] ?? null) || ! array_is_list($v['lines']) || count($v['lines']) > 60) {
                throw $bad('Recette : liste d\'ingrédients invalide (60 au plus)');
            }
            $names = collect($cur['stockItems'])->keyBy('id');
            $lines = [];
            foreach ($v['lines'] as $l) {
                $sid = is_array($l) ? ($l['stockItemId'] ?? null) : null;
                $sub = is_array($l) ? ($l['subRecipeId'] ?? null) : null;
                if (! is_string($sid) && ! is_string($sub)) {
                    throw $bad('Recette : chaque ligne doit indiquer un ingrédient');
                }
                $label = is_string($sid) ? ($names[$sid]['name'] ?? $sid) : $sub;
                if (! $int($l['qty'] ?? null, 1)) {
                    throw $bad("Recette : quantité de « {$label} » manquante ou invalide (nombre entier, au moins 1)");
                }
                if (isset($l['yieldPct']) && ! $int($l['yieldPct'], 1, 100)) {
                    throw $bad("Recette : rendement de « {$label} » entre 1 et 100 %");
                }
                $lines[] = array_filter(['stockItemId' => $sid, 'subRecipeId' => $sub, 'qty' => $l['qty'], 'yieldPct' => $l['yieldPct'] ?? null, 'critical' => ($l['critical'] ?? false) === true ? true : null], static fn ($x) => $x !== null);
            }

            return ['id' => $id, 'portions' => $portions, 'lines' => $lines];
        }
        // stock-items
        $prev = collect($cur['stockItems'])->firstWhere('id', $id);
        $unit = $v['baseUnit'] ?? null;
        if ($name === '' || mb_strlen($name) > 150 || ! in_array($v['kind'] ?? null, self::STOCK_KINDS, true) || ! in_array($unit, self::STOCK_UNITS, true)
            || ! $int($v['minQty'] ?? 0) || ! $int($v['purchaseUnitFactor'] ?? 1, 1)) {
            throw $bad('Article de stock : nom, type, unité (g, ml ou pc), seuil et contenu de l\'unité d\'achat valides');
        }
        $active = ($v['active'] ?? true) !== false;
        foreach ($cur['stockItems'] as $o) {
            if ($o['id'] !== $id && ($o['active'] ?? true) !== false && mb_strtolower(trim((string) $o['name'])) === mb_strtolower($name) && $active) {
                throw new ApiException(409, 'DUPLICATE', 'Un article de stock porte déjà ce nom');
            }
        }
        if ($prev !== null && $prev['baseUnit'] !== $unit && DB::table('sync_ops')->where('op_type', 'stock_event')->where('entity_id', $id)->exists()) {
            throw new ApiException(409, 'UNIT_LOCKED', 'L\'unité ne peut plus changer : cet article a déjà des mouvements de stock');
        }
        if (! $active) {
            $this->assertRemovable($id, $cur);
        }
        $out = ['id' => $id, 'name' => $name, 'kind' => $v['kind'], 'baseUnit' => $unit, 'purchaseUnitFactor' => $v['purchaseUnitFactor'] ?? 1, 'minQty' => $v['minQty'] ?? 0, 'targetQty' => $prev['targetQty'] ?? ($v['targetQty'] ?? null), 'blockWhenOut' => ($v['blockWhenOut'] ?? false) === true, 'active' => $active];
        if (isset($v['purchaseUnitName']) && is_string($v['purchaseUnitName']) && trim($v['purchaseUnitName']) !== '') {
            $out['purchaseUnitName'] = mb_substr(trim($v['purchaseUnitName']), 0, 40);
        }

        return $out;
    }

    /** Un article ne se retire pas s'il est encore en stock ou utilisé par un produit actif. */
    private function assertRemovable(string $id, array $cur): void
    {
        $qty = 0.0;
        foreach (DB::table('sync_ops')->where('op_type', 'stock_event')->where('entity_id', $id)->pluck('payload') as $p) {
            $qty += (float) (json_decode($p, true)['qty'] ?? 0);
        }
        if (abs($qty) > 0.0001) {
            throw new ApiException(409, 'STOCK_NOT_EMPTY', 'Le stock de cet article n\'est pas à zéro : videz-le d\'abord (perte ou inventaire).');
        }
        $recipes = collect($cur['recipes'])->keyBy('id');
        $uses = static fn (?string $rid): bool => $rid !== null && collect($recipes[$rid]['lines'] ?? [])->contains(fn ($l) => ($l['stockItemId'] ?? null) === $id);
        $users = [];
        foreach ($cur['items'] as $i) {
            if (($i['status'] ?? '') === 'archived') {
                continue;
            }
            $hit = ($i['stockItemId'] ?? null) === $id || $uses($i['recipeId'] ?? null);
            foreach ($i['variants'] ?? [] as $var) {
                $hit = $hit || ($var['stockItemId'] ?? null) === $id || $uses($var['recipeId'] ?? null);
            }
            if ($hit) {
                $users[] = $i['name'];
            }
        }
        if ($users !== []) {
            throw new ApiException(409, 'ITEM_IN_USE', 'Utilisé par : '.implode(', ', array_slice($users, 0, 5)).(count($users) > 5 ? '…' : '').'. Retirez-le d\'abord de ces recettes.');
        }
    }

    /** Ajoute l'opération au journal commun : HLC strictement plus grande que la dernière version connue de l'élément. */
    private function write(string $type, string $id, array $value): void
    {
        $opType = self::TYPES[$type];
        $payload = json_encode(['value' => $value], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if (strlen($payload) > (int) config('fastfood.max_payload_bytes')) {
            throw new ApiException(413, 'PAYLOAD_TOO_LARGE', 'Élément trop volumineux');
        }
        $last = DB::table('sync_ops')->where('op_type', $opType)->where('entity_id', $id)->max('hlc');
        $wall = max(now()->getTimestampMs(), $last === null ? 0 : (int) substr($last, 0, 15) + 1);
        $hlc = sprintf('%015d-%05d-web', $wall, 0);
        DB::table('sync_ops')->insert([
            'idempotency_key' => $opType.':'.$id.':'.$hlc,
            'origin_device' => self::ORIGIN,
            'op_type' => $opType,
            'entity' => str_replace('catalog_', '', $opType),
            'entity_id' => $id,
            'payload' => $payload,
            'hlc' => $hlc,
            'created_at_client' => now()->toIso8601String(),
            'received_at' => now(),
        ]);
    }
}
