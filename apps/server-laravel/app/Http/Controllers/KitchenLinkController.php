<?php

namespace App\Http\Controllers;

use App\Enums\Role;
use App\Models\KitchenLink;
use App\Models\RefreshToken;
use App\Models\User;
use App\Services\AuthService;
use App\Support\ApiException;
use App\Support\Audit;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/**
 * Écran de cuisine en ligne : le gérant crée un lien (ou un QR code) lié à un compte cuisine ;
 * la tablette l'ouvre une fois et reste connectée, sans identifiant ni mot de passe. Le gérant peut le révoquer à tout moment.
 */
class KitchenLinkController extends Controller
{
    public function __construct(private readonly AuthService $auth) {}

    public function index(): JsonResponse
    {
        $users = User::pluck('display_name', 'id');
        $rows = KitchenLink::orderByDesc('created_at')->limit(50)->get()->map(fn (KitchenLink $l) => [
            'id' => $l->id, 'label' => $l->label, 'userId' => $l->user_id, 'userName' => $users[$l->user_id] ?? '',
            'createdBy' => $l->created_by, 'createdAt' => $l->created_at?->utc()->format('c'),
            'lastUsedAt' => $l->last_used_at?->utc()->format('c'), 'revoked' => $l->revoked_at !== null,
        ]);

        return response()->json(['links' => $rows->values()->all()]);
    }

    public function store(Request $request): JsonResponse
    {
        $b = $request->json()->all();
        if (is_string($b['staffId'] ?? null)) {
            // cuisinier de « Équipe » (nom + PIN) : le lien ouvre sa session
            $staff = DB::table('staff')->where('id', $b['staffId'])->first();
            if ($staff === null || ! $staff->active || $staff->role !== 'kitchen' || ! in_array('pwa', (array) json_decode($staff->access, true), true)) {
                throw new ApiException(422, 'INVALID_USER', 'Choisissez un compte cuisine actif avec accès PWA');
            }
            $user = $this->auth->kitchenStaffUser($staff);
        } else {
            $user = User::find(is_string($b['userId'] ?? null) ? $b['userId'] : '');
        }
        if ($user === null || ! $user->active || $user->role !== Role::Kitchen) {
            throw new ApiException(422, 'INVALID_USER', 'Choisissez un compte cuisine actif');
        }
        $label = trim((string) ($b['label'] ?? ''));
        $label = $label !== '' ? mb_substr($label, 0, 80) : 'Tablette cuisine';
        $secret = rtrim(strtr(base64_encode(random_bytes(24)), '+/', '-_'), '=');
        $link = KitchenLink::create(['user_id' => $user->id, 'label' => $label, 'token_hash' => hash('sha256', $secret), 'created_by' => $request->user()->username]);
        Audit::record($request->user()->username, 'kitchen_link.create', $link->id.' '.$user->username);

        // le secret n'est montré qu'ici : le serveur n'en garde que l'empreinte
        return response()->json(['id' => $link->id, 'token' => $link->id.'.'.$secret, 'label' => $label], 201);
    }

    public function revoke(Request $request, string $id): JsonResponse
    {
        $link = KitchenLink::find($id) ?? throw new ApiException(404, 'NOT_FOUND', 'Lien introuvable');
        $link->forceFill(['revoked_at' => now()])->save();
        foreach (RefreshToken::where('kitchen_link_id', $id)->whereNull('revoked_at')->distinct()->pluck('family_id') as $family) {
            $this->auth->revokeSession($family, $request->user()->username);
        }
        Audit::record($request->user()->username, 'kitchen_link.revoke', $id);

        return response()->json(['ok' => true]);
    }

    /** Écran de connexion de la cuisine : les noms des cuisiniers (jamais de PIN). */
    public function operators(): JsonResponse
    {
        return response()->json(['operators' => $this->auth->kitchenOperators()]);
    }

    /** Cuisinier : nom + code PIN. */
    public function pinLogin(Request $request): JsonResponse
    {
        $b = $request->json()->all();
        if (! is_string($b['staffId'] ?? null) || ! is_string($b['pin'] ?? null)) {
            throw new ApiException(400, 'BAD_REQUEST', 'Nom et code PIN requis');
        }

        return response()->json($this->auth->kitchenPinLogin($b['staffId'], $b['pin'], (string) $request->ip(), $request->userAgent()));
    }

    /** Tablette : échange le lien contre une session de cuisine. */
    public function exchange(Request $request): JsonResponse
    {
        $token = $request->json('token');
        if (! is_string($token)) {
            throw new ApiException(400, 'BAD_REQUEST', 'Lien manquant');
        }

        return response()->json($this->auth->kitchenLogin($token, (string) $request->ip(), $request->userAgent()));
    }
}
