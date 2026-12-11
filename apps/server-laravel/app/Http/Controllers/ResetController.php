<?php

namespace App\Http\Controllers;

use App\Models\User;
use App\Support\ApiException;
use App\Support\Audit;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;

/**
 * Remise à zéro avant la mise en production : on efface l'activité d'essai (ventes, stock, achats, fournisseurs, instantanés,
 * journal…), les appareils et, sauf demande contraire (keepMenu), le menu (catégories, articles, recettes, articles de stock).
 * Restent tous les comptes (administrateurs, gérants, équipe de caisse avec leur code PIN) et les réglages.
 * Les caisses doivent ensuite être réinstallées (base neuve) et appairées de nouveau : elles récupèrent l'équipe et les réglages.
 */
class ResetController extends Controller
{
    public const CONFIRM = 'REMISE A ZERO';

    /** Ce qui reste dans le journal de synchronisation : le menu et les fiches de stock (sans leurs mouvements). */
    private const KEEP_OPS = ['catalog_category', 'catalog_item', 'recipe', 'stock_item'];

    public function reset(Request $request): JsonResponse
    {
        /** @var User $me */
        $me = $request->user();
        $b = $this->body($request);
        if (! Hash::check($this->str($b, 'password'), $me->password)) {
            Audit::record($me->username, 'reset.refused', 'mot de passe incorrect');
            throw new ApiException(403, 'WRONG_PASSWORD', 'Mot de passe incorrect');
        }
        if (trim((string) ($b['confirm'] ?? '')) !== self::CONFIRM) {
            throw new ApiException(400, 'CONFIRM_REQUIRED', 'Tapez « '.self::CONFIRM.' » pour confirmer');
        }
        $keepMenu = ($b['keepMenu'] ?? false) === true;
        $counts = DB::transaction(function () use ($keepMenu): array {
            $n = [];
            // le menu en ligne n'est pas une table : ce sont les opérations « catalog_* » du journal de synchronisation
            $n['opérations'] = $keepMenu ? DB::table('sync_ops')->whereNotIn('op_type', self::KEEP_OPS)->delete() : DB::table('sync_ops')->delete();
            foreach (['purchase_lines', 'purchases', 'supplier_payments', 'suppliers', 'remote_snapshots', 'device_events', 'device_commands', 'kitchen_links', 'pairing_codes', 'devices'] as $t) {
                $n[$t] = DB::table($t)->delete();
            }
            // les comptes (en ligne et équipe de caisse) sont tous gardés
            $n['journal'] = DB::table('audit_logs')->delete();

            return $n;
        });
        // les copies de sauvegarde des caisses contiennent toute l'ancienne activité (menu, stock, ventes) : les restaurer annulerait la remise à zéro
        $disk = \Illuminate\Support\Facades\Storage::disk('local');
        $counts['sauvegardes'] = count($disk->allFiles('backups'));
        $disk->deleteDirectory('backups');
        Cache::flush(); // catalogue, stock et limites recalculés
        Audit::record($me->username, 'reset.done', json_encode($counts, JSON_UNESCAPED_UNICODE) ?: '');

        return response()->json(['ok' => true, 'removed' => $counts]);
    }
}
