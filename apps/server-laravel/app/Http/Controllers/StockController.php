<?php

namespace App\Http\Controllers;

use App\Support\ApiException;
use App\Support\Audit;
use Illuminate\Contracts\Cache\LockTimeoutException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

/**
 * Stock et achats côté gérant (en ligne). Les quantités et la valeur sont calculées ICI à partir du journal commun des caisses
 * (même règle que la caisse : coût moyen pondéré) ; un achat saisi en ligne s'enregistre tout de suite et ajoute ses entrées
 * de stock au journal, que chaque caisse reçoit à sa prochaine synchronisation. Aucune dépendance envers une caisse allumée.
 */
class StockController extends Controller
{
    private const PAYMENTS = ['cash', 'wave', 'orange_money', 'credit'];

    /** Arrondi de la caisse (demi vers le haut, valeurs positives). */
    private static function divRound(int $a, int $b): int
    {
        return intdiv(2 * $a + $b, 2 * $b);
    }

    /** @return list<array<string,mixed>> événements de stock du journal, du plus ancien au plus récent (HLC, identifiant). */
    private static function events(?string $itemId = null): array
    {
        $q = DB::table('sync_ops')->where('op_type', 'stock_event');
        if ($itemId !== null) {
            $q->where('entity_id', $itemId);
        }
        $out = [];
        foreach ($q->select('payload', 'seq')->orderBy('seq')->cursor() as $r) {
            $e = json_decode($r->payload, true);
            if (is_array($e) && isset($e['itemId'], $e['qty'], $e['kind'])) {
                $e['_seq'] = (int) $r->seq;
                $out[] = $e;
            }
        }
        usort($out, static fn (array $a, array $b): int => [(string) ($a['hlc'] ?? ''), (string) ($a['id'] ?? '')] <=> [(string) ($b['hlc'] ?? ''), (string) ($b['id'] ?? '')]);

        return $out;
    }

    /** @return array<string,array{qty:int,value:int}> */
    private static function valuation(array $events): array
    {
        $st = [];
        foreach ($events as $e) {
            if (in_array($e['kind'], ['transfer_in', 'transfer_out'], true)) {
                continue;
            }
            $id = (string) $e['itemId'];
            $s = $st[$id] ?? ['qty' => 0, 'value' => 0];
            $qty = (int) $e['qty'];
            if ($qty > 0) {
                $s['value'] += isset($e['value']) ? (int) $e['value'] : ($s['qty'] > 0 ? self::divRound($s['value'] * $qty, $s['qty']) : 0);
                $s['qty'] += $qty;
            } else {
                $out = -$qty;
                $cost = $s['qty'] > 0 ? min($s['value'], self::divRound($s['value'] * $out, $s['qty'])) : 0;
                $s['qty'] -= $out;
                $s['value'] -= $cost;
                if ($s['qty'] === 0) {
                    $s['value'] = 0;
                }
            }
            $st[$id] = $s;
        }

        return $st;
    }

    public function stock(): JsonResponse
    {
        $cur = CatalogController::current();
        $val = self::valuation(self::events());
        $items = [];
        foreach ($cur['stockItems'] as $i) {
            if (($i['active'] ?? true) === false) {
                continue;
            }
            $qty = $val[$i['id']]['qty'] ?? 0;
            $min = (int) ($i['minQty'] ?? 0);
            $items[] = $i + ['qty' => $qty, 'value' => $val[$i['id']]['value'] ?? 0, 'below' => $min > 0 && $qty < $min];
        }

        return response()->json(['items' => $items]);
    }

    /** Stock lisible par la cuisine (sans valeurs ni coûts) : sert quand la caisse n'a pas publié ses ingrédients. */
    public function kitchenStock(): JsonResponse
    {
        $items = array_map(static fn (array $i): array => [
            'id' => $i['id'], 'name' => $i['name'], 'kind' => $i['kind'] ?? 'ingredient', 'baseUnit' => $i['baseUnit'] ?? '', 'qty' => max(0, (int) $i['qty']),
        ], json_decode($this->stock()->getContent(), true)['items']);

        return response()->json(['items' => $items]);
    }

    public function movements(Request $request): JsonResponse
    {
        $names = collect(CatalogController::current()['stockItems'])->keyBy('id');
        $item = $request->query('item');
        $kind = $request->query('kind');
        $rows = array_reverse(self::events(is_string($item) && $item !== '' ? $item : null));
        $day = $request->query('day');
        $day = is_string($day) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $day) === 1 ? $day : null; // jour UTC (heure de Dakar), comme la caisse
        $rows = array_values(array_filter($rows, static fn (array $e): bool => (! is_string($kind) || $kind === '' || $e['kind'] === $kind)
            && ($day === null || str_starts_with(self::iso($e['at'] ?? '1970-01-01'), $day))));
        $off = max(0, (int) $request->query('offset', 0));
        $lim = min(500, max(1, (int) $request->query('limit', 100)));
        $page = array_map(static fn (array $e): array => [
            'seq' => $e['_seq'], 'kind' => $e['kind'], 'itemId' => $e['itemId'], 'itemName' => $names[$e['itemId']]['name'] ?? $e['itemId'], 'unit' => $names[$e['itemId']]['baseUnit'] ?? '',
            'qty' => (int) $e['qty'], 'value' => $e['value'] ?? null, 'reason' => $e['reason'] ?? null, 'ref' => $e['ref'] ?? null, 'orderNumber' => null,
            'at' => $e['at'] ?? null, 'actor' => str_starts_with((string) ($e['actorId'] ?? ''), 'web:') ? substr((string) $e['actorId'], 4) : null,
        ], array_slice($rows, $off, $lim));

        return response()->json(['movements' => $page, 'total' => count($rows)]);
    }

    // ── Fournisseurs ──
    private static function supplier(object $r): array
    {
        return ['id' => $r->id, 'name' => $r->name, 'phone' => $r->phone, 'paymentTerms' => $r->payment_terms, 'leadDays' => (int) $r->lead_days, 'active' => (bool) $r->active];
    }

    public function suppliers(): JsonResponse
    {
        return response()->json(['suppliers' => DB::table('suppliers')->orderByDesc('active')->orderBy('name')->get()->map(fn ($r) => self::supplier($r))]);
    }

    public function saveSupplier(Request $request, ?string $id = null): JsonResponse
    {
        $b = $this->body($request);
        $name = trim($this->str($b, 'name'));
        $terms = $b['paymentTerms'] ?? 'cash';
        if (mb_strlen($name) > 150 || ! in_array($terms, self::PAYMENTS, true)) {
            throw new ApiException(400, 'BAD_REQUEST', 'Fournisseur : nom (150 caractères max) et conditions de paiement valides');
        }
        $row = ['name' => $name, 'phone' => isset($b['phone']) && is_string($b['phone']) && trim($b['phone']) !== '' ? mb_substr(trim($b['phone']), 0, 40) : null, 'payment_terms' => $terms,
            'lead_days' => max(0, min(365, (int) ($b['leadDays'] ?? 0))), 'updated_at' => now()];
        if (isset($b['active'])) {
            $row['active'] = (bool) $b['active'];
        }
        if ($id === null) {
            $id = 'sup-'.Str::lower(Str::random(14));
            DB::table('suppliers')->insert($row + ['id' => $id, 'active' => true, 'created_at' => now()]);
        } elseif (DB::table('suppliers')->where('id', $id)->update($row) === 0 && ! DB::table('suppliers')->where('id', $id)->exists()) {
            throw new ApiException(404, 'NOT_FOUND', 'Fournisseur inconnu');
        }
        Audit::record($request->user()->username, 'supplier.save', $id);

        return response()->json(['id' => $id], $request->isMethod('POST') ? 201 : 200);
    }

    /** Retire un fournisseur soldé : masqué s'il a un historique (relevé gardé), effacé sinon. */
    public function removeSupplier(Request $request, string $id): JsonResponse
    {
        $s = DB::table('suppliers')->where('id', $id)->first();
        if ($s === null) {
            throw new ApiException(404, 'NOT_FOUND', 'Fournisseur inconnu');
        }
        $l = self::ledger($s);
        if ($l['balance'] > 0) {
            throw new ApiException(409, 'SUPPLIER_DUE', "Impossible de supprimer : il reste {$l['balance']} F à payer à ce fournisseur");
        }
        if ($l['balance'] < 0) {
            throw new ApiException(409, 'SUPPLIER_ADVANCE', 'Impossible de supprimer : ce fournisseur a encore une avance de '.(-$l['balance']).' F');
        }
        $used = $l['entries'] !== [];
        if ($used) {
            DB::table('suppliers')->where('id', $id)->update(['active' => false, 'updated_at' => now()]);
        } else {
            DB::table('suppliers')->where('id', $id)->delete();
        }
        Audit::record($request->user()->username, $used ? 'supplier.archive' : 'supplier.delete', $id);

        return response()->json(['removed' => $used ? 'archived' : 'deleted']);
    }

    // ── Comptes fournisseurs : solde, acomptes, paiements ──
    private static function owedAtReceipt(?string $method, ?int $paid, int $total): int
    {
        return $method === 'credit' ? $total : max(0, $total - ($paid ?? $total));
    }

    private static function iso(mixed $d): string
    {
        return \Illuminate\Support\Carbon::parse($d, 'UTC')->format('Y-m-d\TH:i:s.v\Z');
    }

    /** Relevé d'un fournisseur (même règle que la caisse) : les paiements soldent d'abord les achats les plus anciens ; le surplus reste une avance. */
    private static function ledger(object $sup): array
    {
        $rows = [];
        foreach (DB::table('purchases')->where('supplier_id', $sup->id)->orderBy('received_at')->orderBy('id')->get() as $p) {
            $rows[] = ['type' => 'purchase', 'id' => $p->id, 'at' => self::iso($p->received_at), 'amount' => (int) $p->total,
                'owed' => self::owedAtReceipt($p->payment_method, $p->paid_amount === null ? null : (int) $p->paid_amount, (int) $p->total), 'method' => $p->payment_method, 'deliveryNote' => $p->delivery_note, 'balance' => 0];
        }
        $paid = 0;
        foreach (DB::table('supplier_payments')->where('supplier_id', $sup->id)->orderBy('paid_at')->orderBy('id')->get() as $p) {
            $rows[] = ['type' => $p->kind, 'id' => $p->id, 'at' => self::iso($p->paid_at), 'amount' => (int) $p->amount, 'method' => $p->method, 'reference' => $p->reference, 'note' => $p->note, 'actor' => $p->created_by, 'balance' => 0];
            $paid += (int) $p->amount;
        }
        usort($rows, static fn (array $a, array $b): int => [$a['at'], $a['type'] === 'purchase' ? 0 : 1] <=> [$b['at'], $b['type'] === 'purchase' ? 0 : 1]);
        $balance = 0;
        foreach ($rows as &$r) {
            $balance += $r['type'] === 'purchase' ? $r['owed'] : -$r['amount'];
            $r['balance'] = $balance;
        }
        unset($r);
        $credit = $paid;
        foreach ($rows as &$r) {
            if ($r['type'] !== 'purchase') {
                continue;
            }
            $used = min($r['owed'], $credit);
            $credit -= $used;
            $r['remaining'] = $r['owed'] - $used;
            $r['status'] = $r['owed'] === 0 || $used === $r['owed'] ? 'paid' : ($used > 0 ? 'partial' : 'unpaid');
        }
        unset($r);
        $last = static function (callable $f) use ($rows): ?string {
            foreach (array_reverse($rows) as $r) {
                if ($f($r)) {
                    return $r['at'];
                }
            }

            return null;
        };

        return ['supplier' => ['id' => $sup->id, 'name' => $sup->name, 'phone' => $sup->phone, 'active' => (bool) $sup->active], 'entries' => $rows,
            'purchased' => array_sum(array_map(static fn (array $r): int => $r['type'] === 'purchase' ? $r['amount'] : 0, $rows)), 'paid' => $paid, 'balance' => $balance,
            'lastPurchaseAt' => $last(static fn (array $r): bool => $r['type'] === 'purchase'), 'lastPaymentAt' => $last(static fn (array $r): bool => $r['type'] !== 'purchase')];
    }

    public function supplierAccounts(): JsonResponse
    {
        $accounts = [];
        foreach (DB::table('suppliers')->orderByDesc('active')->orderBy('name')->get() as $s) {
            $l = self::ledger($s);
            $accounts[] = ['id' => $s->id, 'name' => $s->name, 'phone' => $s->phone, 'active' => (bool) $s->active, 'balance' => $l['balance'], 'purchased' => $l['purchased'], 'paid' => $l['paid'], 'lastPurchaseAt' => $l['lastPurchaseAt'], 'lastPaymentAt' => $l['lastPaymentAt']];
        }

        return response()->json(['accounts' => $accounts, 'totalDue' => array_sum(array_map(static fn (array $a): int => max(0, $a['balance']), $accounts)), 'totalAdvance' => array_sum(array_map(static fn (array $a): int => max(0, -$a['balance']), $accounts))]);
    }

    public function supplierLedger(string $id): JsonResponse
    {
        $s = DB::table('suppliers')->where('id', $id)->first();
        if ($s === null) {
            throw new ApiException(404, 'NOT_FOUND', 'Fournisseur inconnu');
        }

        return response()->json(self::ledger($s));
    }

    /** Acompte ou paiement. En ligne, un paiement « espèces » est noté mais ne sort pas du tiroir de la caisse (il se fait hors caisse). */
    public function addSupplierPayment(Request $request, string $id): JsonResponse
    {
        $s = DB::table('suppliers')->where('id', $id)->first();
        if ($s === null) {
            throw new ApiException(404, 'NOT_FOUND', 'Fournisseur inconnu');
        }
        $b = $this->body($request);
        $kind = $b['kind'] ?? null;
        $method = $b['method'] ?? null;
        $amount = $b['amount'] ?? null;
        if (! in_array($kind, ['advance', 'payment'], true)) {
            throw new ApiException(400, 'BAD_REQUEST', 'Acompte ou paiement ?');
        }
        if (! in_array($method, ['cash', 'wave', 'orange_money'], true)) {
            throw new ApiException(400, 'BAD_REQUEST', 'Mode de paiement : espèces, Wave ou Orange Money');
        }
        if (! is_int($amount) || $amount < 1 || $amount > 100_000_000_000) {
            throw new ApiException(400, 'BAD_REQUEST', 'Montant : entier FCFA supérieur à 0');
        }
        $clip = static fn (mixed $v, int $n): ?string => is_string($v) && trim($v) !== '' ? mb_substr(trim($v), 0, $n) : null;
        $pid = 'spy-'.sprintf('%013x', (int) (microtime(true) * 1_000_000)).Str::lower(Str::random(6));
        $at = now();
        DB::table('supplier_payments')->insert(['id' => $pid, 'supplier_id' => $id, 'kind' => $kind, 'amount' => $amount, 'method' => $method, 'reference' => $clip($b['reference'] ?? null, 80),
            'note' => $clip($b['note'] ?? null, 300), 'created_by' => $request->user()->username, 'paid_at' => $at, 'created_at' => $at, 'updated_at' => $at]);
        Audit::record($request->user()->username, 'supplier.'.$kind, $id.' '.$amount.' F '.$method);

        return response()->json(['id' => $pid, 'ledger' => self::ledger($s)], 201);
    }

    // ── Achats ──
    private static function purchaseRow(object $r, array $suppliers): array
    {
        return ['id' => $r->id, 'receivedAt' => \Illuminate\Support\Carbon::parse($r->received_at, 'UTC')->format('Y-m-d\TH:i:s.v\Z'), 'supplier' => $suppliers[$r->supplier_id] ?? null, 'supplierId' => $r->supplier_id,
            'deliveryNote' => $r->delivery_note, 'note' => $r->note, 'paymentMethod' => $r->payment_method, 'paidAmount' => $r->paid_amount === null ? null : (int) $r->paid_amount,
            'total' => (int) $r->total, 'lines' => (int) $r->line_count, 'actor' => $r->created_by];
    }

    public function purchases(Request $request): JsonResponse
    {
        $sup = DB::table('suppliers')->pluck('name', 'id')->all();
        $q = DB::table('purchases')->orderByDesc('received_at')->orderByDesc('id')->limit(min(500, max(1, (int) $request->query('limit', 100))));
        if (is_string($request->query('supplier')) && $request->query('supplier') !== '') {
            $q->where('supplier_id', $request->query('supplier'));
        }
        $rows = $q->get()->map(fn ($r) => self::purchaseRow($r, $sup))->all();
        $credit = (int) json_decode($this->supplierAccounts()->getContent(), true)['totalDue']; // reste dû, après acomptes et paiements

        return response()->json(['purchases' => $rows, 'creditOutstanding' => $credit]);
    }

    public function purchase(string $id): JsonResponse
    {
        $r = DB::table('purchases')->where('id', $id)->first();
        if ($r === null) {
            throw new ApiException(404, 'NOT_FOUND', 'Achat introuvable');
        }
        $names = collect(CatalogController::current()['stockItems'])->keyBy('id');
        $items = DB::table('purchase_lines')->where('purchase_id', $id)->orderBy('id')->get()->map(fn ($l) => ['itemId' => $l->item_id, 'name' => $names[$l->item_id]['name'] ?? $l->item_id,
            'unit' => $names[$l->item_id]['baseUnit'] ?? '', 'qty' => (int) $l->qty, 'totalCost' => (int) $l->total_cost, 'lot' => $l->lot, 'dlc' => $l->dlc])->all();

        return response()->json(['purchase' => self::purchaseRow($r, DB::table('suppliers')->pluck('name', 'id')->all()) + ['items' => $items]]);
    }

    /** Enregistre un achat (ou une simple réception : sans fournisseur). Le stock en ligne monte aussitôt ; chaque caisse reçoit les entrées. */
    public function createPurchase(Request $request): JsonResponse
    {
        $b = $this->body($request);
        $bad = static fn (string $m): ApiException => new ApiException(400, 'BAD_REQUEST', $m);
        $lines = $b['lines'] ?? null;
        if (! is_array($lines) || ! array_is_list($lines) || $lines === [] || count($lines) > 60) {
            throw $bad('Ajoutez au moins un article');
        }
        $stock = collect(CatalogController::current()['stockItems'])->filter(fn ($i) => ($i['active'] ?? true) !== false)->keyBy('id');
        $today = now()->format('Y-m-d');
        $clean = [];
        foreach ($lines as $l) {
            $item = is_array($l) ? ($l['itemId'] ?? null) : null;
            if (! is_string($item) || ! isset($stock[$item])) {
                throw $bad('Article de stock inconnu');
            }
            if (! is_int($l['qty'] ?? null) || $l['qty'] < 1 || $l['qty'] > 1_000_000_000 || ! is_int($l['totalCost'] ?? null) || $l['totalCost'] < 0 || $l['totalCost'] > 100_000_000_000) {
                throw $bad('Quantité (entier ≥ 1) et coût total (entier FCFA) requis');
            }
            $dlc = isset($l['dlc']) && $l['dlc'] !== '' ? $l['dlc'] : null;
            if ($dlc !== null && (! is_string($dlc) || preg_match('/^\d{4}-\d{2}-\d{2}$/', $dlc) !== 1 || $dlc < $today)) {
                throw $bad('DLC invalide ou déjà dépassée : un produit périmé est refusé');
            }
            $lot = isset($l['lot']) && is_string($l['lot']) && trim($l['lot']) !== '' ? mb_substr(trim($l['lot']), 0, 40) : null;
            $clean[] = ['item' => $item, 'qty' => $l['qty'], 'cost' => $l['totalCost'], 'lot' => $lot, 'dlc' => $dlc];
        }
        $supplier = isset($b['supplierId']) && $b['supplierId'] !== '' ? $b['supplierId'] : null;
        if ($supplier !== null && (! is_string($supplier) || ! DB::table('suppliers')->where('id', $supplier)->exists())) {
            throw $bad('Fournisseur inconnu');
        }
        $pay = $b['paymentMethod'] ?? null;
        if ($pay !== null && $pay !== '' && ! in_array($pay, self::PAYMENTS, true)) {
            throw $bad('Mode de paiement inconnu');
        }
        $pay = $pay === '' ? null : $pay;
        $total = array_sum(array_column($clean, 'cost'));
        $paid = $pay === 'credit' ? 0 : (isset($b['paidAmount']) && is_int($b['paidAmount']) && $b['paidAmount'] >= 0 ? $b['paidAmount'] : ($pay !== null ? $total : null));
        $str = static fn (mixed $v, int $n): ?string => is_string($v) && trim($v) !== '' ? mb_substr(trim($v), 0, $n) : null;
        $id = 'pur-'.sprintf('%013x', (int) (microtime(true) * 1_000_000)).Str::lower(Str::random(6)); // l'identifiant suit l'ordre de création
        $who = $request->user()->username;

        $lock = Cache::lock('fastfood:sync-push', 30);
        try {
            $lock->block((int) config('fastfood.push.lock_wait', 5));
        } catch (LockTimeoutException) {
            throw new ApiException(503, 'BUSY', 'Serveur occupé, réessayez', ['Retry-After' => '2']);
        }
        try {
            DB::transaction(function () use ($id, $supplier, $b, $str, $pay, $paid, $total, $clean, $who): void {
                $at = now();
                DB::table('purchases')->insert(['id' => $id, 'supplier_id' => $supplier, 'delivery_note' => $str($b['deliveryNote'] ?? null, 200), 'note' => $str($b['note'] ?? null, 300), 'payment_method' => $pay,
                    'paid_amount' => $paid, 'total' => $total, 'line_count' => count($clean), 'created_by' => $who, 'received_at' => $at, 'created_at' => $at, 'updated_at' => $at]);
                $wall = $at->getTimestampMs();
                foreach ($clean as $n => $l) {
                    DB::table('purchase_lines')->insert(['purchase_id' => $id, 'item_id' => $l['item'], 'qty' => $l['qty'], 'total_cost' => $l['cost'], 'lot' => $l['lot'], 'dlc' => $l['dlc']]);
                    $eid = 'rcpt:'.$id.':'.$l['item'].':'.($l['lot'] ?? '').($n > 0 ? ':'.$n : '');
                    $hlc = sprintf('%015d-%05d-web', $wall, $n);
                    $event = ['id' => $eid, 'kind' => 'receipt', 'itemId' => $l['item'], 'locationId' => 'main', 'qty' => $l['qty'], 'value' => $l['cost'], 'ref' => $id, 'hlc' => $hlc, 'at' => $at->toIso8601ZuluString('millisecond'), 'actorId' => 'web:'.$who]
                        + ($l['lot'] !== null ? ['lot' => $l['lot']] : []) + ($l['dlc'] !== null ? ['dlc' => $l['dlc']] : []);
                    DB::table('sync_ops')->insert(['idempotency_key' => 'stock:'.$eid, 'origin_device' => CatalogController::ORIGIN, 'op_type' => 'stock_event', 'entity' => 'stock_item', 'entity_id' => $l['item'],
                        'payload' => json_encode($event, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), 'hlc' => $hlc, 'created_at_client' => $at->toIso8601String(), 'received_at' => $at]);
                }
                Audit::record($who, 'purchase.create', $id.' '.count($clean).' ligne(s) '.$total.' F');
            });
        } finally {
            $lock->release();
        }

        return response()->json(['purchaseId' => $id, 'receiptId' => $id], 201);
    }
}
