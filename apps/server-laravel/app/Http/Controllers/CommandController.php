<?php

namespace App\Http\Controllers;

use App\Support\ApiException;
use App\Support\Audit;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

/**
 * Décisions du gérant à distance : la PWA en ligne dépose une commande (ex. valider ou rejeter une sortie d'espèces, valider ou refuser une fermeture de caisse),
 * la caisse la récupère à sa prochaine synchronisation, l'applique chez elle et renvoie le résultat.
 */
class CommandController extends Controller
{
    private const TYPES = ['movement.review', 'closing.review', 'refund.review', 'approval.review', 'sessions.revoke', 'kitchen.bump', 'kitchen.status', 'kitchen.outage.clear', 'kitchen.outage.report', 'kitchen.ingredient.take', 'kitchen.ingredient.discard'];
    private const KITCHEN_TYPES = ['kitchen.bump', 'kitchen.status', 'kitchen.outage.clear', 'kitchen.outage.report', 'kitchen.ingredient.take', 'kitchen.ingredient.discard'];

    /** PWA : dépose une décision. Une décision déjà en attente pour la même sortie n'est pas dupliquée. */
    public function store(Request $request): JsonResponse
    {
        $b = $request->json()->all();
        $type = $b['type'] ?? null;
        $p = $b['payload'] ?? null;
        if (! is_string($type) || ! in_array($type, self::TYPES, true) || ! is_array($p)) {
            throw new ApiException(400, 'BAD_REQUEST', 'Commande inconnue');
        }
        $isKitchen = in_array($type, self::KITCHEN_TYPES, true);
        if ($request->user()->role === \App\Enums\Role::Kitchen && ! $isKitchen) {
            throw new ApiException(403, 'FORBIDDEN', 'Droits insuffisants');
        }
        if ($isKitchen) {
            $id = is_string($p['id'] ?? null) ? $p['id'] : '';
            $status = $p['status'] ?? null;
            if (preg_match('/^[A-Za-z0-9_-]{1,64}$/', $id) !== 1 || ($type === 'kitchen.status' && ! in_array($status, ['new', 'preparing', 'ready', 'served'], true))) {
                throw new ApiException(400, 'BAD_REQUEST', 'Commande de cuisine invalide');
            }
            if ($type === 'kitchen.outage.report' && ! in_array($p['kind'] ?? null, ['item', 'stock'], true)) {
                throw new ApiException(400, 'BAD_REQUEST', 'Produit ou ingrédient ?');
            }
            $qty = (int) ($p['qty'] ?? 0);
            if ($type === 'kitchen.ingredient.take' && ($qty < 1 || $qty > 1_000_000)) {
                throw new ApiException(400, 'BAD_REQUEST', 'Quantité invalide');
            }
            $payload = ['id' => $id, 'by' => $request->user()->username]
                + ($type === 'kitchen.ingredient.take' ? ['qty' => $qty] : [])
                + ($type === 'kitchen.status' ? ['status' => $status] : [])
                + ($type === 'kitchen.outage.report' ? ['kind' => $p['kind'], 'note' => mb_substr(trim((string) ($p['note'] ?? '')), 0, 200)] : []);
            $cid = sprintf('%013x', (int) (microtime(true) * 1_000_000)).Str::lower(Str::random(19));
            DB::table('device_commands')->insert(['id' => $cid, 'type' => $type, 'payload' => json_encode($payload), 'created_by' => $request->user()->username, 'created_at' => now()]);

            return response()->json(['queued' => true, 'id' => $cid], 202);
        }
        if ($type === 'sessions.revoke') {
            // Coupe toutes les sessions ouvertes sur le poste caisse (PIN) ; la caisse les retire à sa prochaine synchronisation.
            foreach (DB::table('device_commands')->whereNull('applied_at')->where('type', $type)->get() as $c) {
                return response()->json(['queued' => true, 'id' => $c->id], 202);
            }
            $id = sprintf('%013x', (int) (microtime(true) * 1_000_000)).Str::lower(Str::random(19));
            DB::table('device_commands')->insert(['id' => $id, 'type' => $type, 'payload' => json_encode(['by' => $request->user()->username]), 'created_by' => $request->user()->username, 'created_at' => now()]);
            Audit::record($request->user()->username, 'command.'.$type, 'caisse');

            return response()->json(['queued' => true, 'id' => $id], 202);
        }
        if ($type === 'refund.review' || $type === 'approval.review') {
            // Remboursement, ou action du caissier (annulation, remise, tiroir…), validé ou refusé par le gérant à distance demandé par un caissier, validé (la caisse rembourse sur les moyens de la vente) ou refusé par le gérant à distance
            $req = $p['requestId'] ?? null;
            $decision = $p['decision'] ?? null;
            $reason = isset($p['reason']) && is_string($p['reason']) ? trim($p['reason']) : '';
            if (! is_string($req) || preg_match('/^[A-Za-z0-9_-]{1,64}$/', $req) !== 1) {
                throw new ApiException(400, 'BAD_REQUEST', 'Demande inconnue');
            }
            if (! in_array($decision, ['approved', 'refused'], true)) {
                throw new ApiException(400, 'BAD_REQUEST', 'Décision : approved ou refused');
            }
            if ($decision === 'refused' && $reason === '') {
                throw new ApiException(400, 'REASON_REQUIRED', 'Motif du refus obligatoire');
            }
            foreach (DB::table('device_commands')->whereNull('applied_at')->where('type', $type)->get() as $c) {
                if ((json_decode($c->payload, true)['requestId'] ?? null) === $req) {
                    return response()->json(['queued' => true, 'id' => $c->id], 202);
                }
            }
            $payload = ['requestId' => $req, 'decision' => $decision, 'reason' => mb_substr($reason, 0, 200), 'by' => $request->user()->username];
            $id = sprintf('%013x', (int) (microtime(true) * 1_000_000)).Str::lower(Str::random(19));
            DB::table('device_commands')->insert(['id' => $id, 'type' => $type, 'payload' => json_encode($payload), 'created_by' => $request->user()->username, 'created_at' => now()]);
            Audit::record($request->user()->username, 'command.'.$type, $req.' '.$decision);

            return response()->json(['queued' => true, 'id' => $id], 202);
        }
        if ($type === 'closing.review') {
            // Fermeture de caisse validée (Z créé et imprimé par la caisse) ou refusée (recomptage demandé) par le gérant à distance
            $session = $p['sessionId'] ?? null;
            $decision = $p['decision'] ?? null;
            $reason = isset($p['reason']) && is_string($p['reason']) ? trim($p['reason']) : '';
            if (! is_string($session) || preg_match('/^[A-Za-z0-9_-]{1,64}$/', $session) !== 1) {
                throw new ApiException(400, 'BAD_REQUEST', 'Fermeture inconnue');
            }
            if (! in_array($decision, ['validated', 'refused'], true)) {
                throw new ApiException(400, 'BAD_REQUEST', 'Décision : validated ou refused');
            }
            if ($decision === 'refused' && $reason === '') {
                throw new ApiException(400, 'REASON_REQUIRED', 'Motif du refus obligatoire');
            }
            foreach (DB::table('device_commands')->whereNull('applied_at')->where('type', $type)->get() as $c) {
                if ((json_decode($c->payload, true)['sessionId'] ?? null) === $session) {
                    return response()->json(['queued' => true, 'id' => $c->id], 202);
                }
            }
            $payload = ['sessionId' => $session, 'decision' => $decision, 'reason' => mb_substr($reason, 0, 200), 'by' => $request->user()->username];
            $id = sprintf('%013x', (int) (microtime(true) * 1_000_000)).Str::lower(Str::random(19));
            DB::table('device_commands')->insert(['id' => $id, 'type' => $type, 'payload' => json_encode($payload), 'created_by' => $request->user()->username, 'created_at' => now()]);
            Audit::record($request->user()->username, 'command.'.$type, $session.' '.$decision);

            return response()->json(['queued' => true, 'id' => $id], 202);
        }
        $movement = $p['movementId'] ?? null;
        $decision = $p['decision'] ?? null;
        $reason = isset($p['reason']) && is_string($p['reason']) ? trim($p['reason']) : '';
        if (! is_string($movement) || preg_match('/^[A-Za-z0-9_-]{1,64}$/', $movement) !== 1) {
            throw new ApiException(400, 'BAD_REQUEST', 'Sortie inconnue');
        }
        if (! in_array($decision, ['validated', 'rejected'], true)) {
            throw new ApiException(400, 'BAD_REQUEST', 'Décision : validated ou rejected');
        }
        if ($decision === 'rejected' && $reason === '') {
            throw new ApiException(400, 'REASON_REQUIRED', 'Motif du rejet obligatoire');
        }
        $payload = ['movementId' => $movement, 'decision' => $decision, 'reason' => mb_substr($reason, 0, 200), 'by' => $request->user()->username];
        foreach (DB::table('device_commands')->whereNull('applied_at')->where('type', $type)->get() as $c) {
            if ((json_decode($c->payload, true)['movementId'] ?? null) === $movement) {
                return response()->json(['queued' => true, 'id' => $c->id], 202);
            }
        }
        // identifiant qui commence par l'heure (microsecondes) : l'ordre des décisions est celui où le gérant les a prises, même dans la même seconde
        $id = sprintf('%013x', (int) (microtime(true) * 1_000_000)).Str::lower(Str::random(19));
        DB::table('device_commands')->insert(['id' => $id, 'type' => $type, 'payload' => json_encode($payload), 'created_by' => $request->user()->username, 'created_at' => now()]);
        Audit::record($request->user()->username, 'command.'.$type, $movement.' '.$decision);

        return response()->json(['queued' => true, 'id' => $id], 202);
    }

    /** Caisse : commandes à appliquer. */
    public function pending(): JsonResponse
    {
        $rows = DB::table('device_commands')->whereNull('applied_at')->orderBy('created_at')->orderBy('id')->limit(50)->get();

        return response()->json(['commands' => $rows->map(fn ($c) => ['id' => $c->id, 'type' => $c->type, 'payload' => json_decode($c->payload, true), 'createdBy' => $c->created_by])->all()]);
    }

    /** Caisse : résultat de l'application (ok ou refus, avec message). */
    public function result(Request $request, string $id): JsonResponse
    {
        $b = $request->json()->all();
        $n = DB::table('device_commands')->where('id', $id)->whereNull('applied_at')->update([
            'applied_at' => now(), 'ok' => (bool) ($b['ok'] ?? false), 'message' => mb_substr((string) ($b['message'] ?? ''), 0, 300),
        ]);
        if ($n === 0) {
            throw new ApiException(404, 'NOT_FOUND', 'Commande inconnue ou déjà traitée');
        }

        return response()->json(['ok' => true]);
    }
}
