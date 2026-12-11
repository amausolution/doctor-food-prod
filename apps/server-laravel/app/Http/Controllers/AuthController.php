<?php

namespace App\Http\Controllers;

use App\Models\User;
use App\Services\AuthService;
use App\Support\ApiException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class AuthController extends Controller
{
    public function __construct(private readonly AuthService $auth) {}

    public function login(Request $request): JsonResponse
    {
        $b = $this->body($request);

        return response()->json($this->auth->login(
            $this->str($b, 'username'),
            $this->str($b, 'password'),
            isset($b['totp']) && is_string($b['totp']) ? $b['totp'] : null,
            (string) $request->ip(),
            $request->userAgent(),
            isset($b['trustToken']) && is_string($b['trustToken']) ? $b['trustToken'] : null,
            ($b['trust'] ?? false) === true,
        ));
    }

    public function refresh(Request $request): JsonResponse
    {
        return response()->json($this->auth->refresh($this->str($this->body($request), 'refreshToken')));
    }

    public function logout(Request $request): JsonResponse
    {
        $this->auth->logout($this->str($this->body($request), 'refreshToken'));

        return response()->json(['ok' => true]);
    }

    public function me(Request $request): JsonResponse
    {
        /** @var User $u */
        $u = $request->user();

        return response()->json(['id' => $u->id, 'username' => $u->username, 'displayName' => $u->display_name, 'role' => $u->role->value, 'totpEnabled' => (bool) $u->totp_enabled]);
    }

    /** Changer son propre mot de passe (gérant, administrateur, comptable). */
    public function changePassword(Request $request): JsonResponse
    {
        /** @var User $u */
        $u = $request->user();
        if ($u->staff_id !== null) {
            throw new ApiException(403, 'FORBIDDEN', 'Ce compte se connecte avec son code PIN');
        }
        $b = $this->body($request);
        $name = (string) ($u->currentAccessToken()->name ?? '');
        $family = str_starts_with($name, 'access:') ? substr($name, 7) : null;
        $this->auth->changePassword($u, $this->str($b, 'currentPassword'), $this->str($b, 'newPassword'), $family, (string) $request->ip());

        return response()->json(['ok' => true]);
    }

    public function totpSetup(Request $request): JsonResponse
    {
        return response()->json($this->auth->beginTotp($request->user()));
    }

    /** Changer son propre identifiant de connexion (mot de passe redemandé). */
    public function changeUsername(Request $request): JsonResponse
    {
        /** @var User $u */
        $u = $request->user();
        if ($u->staff_id !== null) {
            throw new ApiException(403, 'FORBIDDEN', 'Ce compte se connecte avec son code PIN');
        }
        $b = $this->body($request);

        return response()->json(['username' => $this->auth->changeUsername($u, $this->str($b, 'password'), $this->str($b, 'username'), (string) $request->ip())]);
    }

    /** Réaffiche le QR code de double authentification (mot de passe redemandé) pour l'ajouter sur un autre téléphone. */
    public function totpShow(Request $request): JsonResponse
    {
        return response()->json($this->auth->showTotp($request->user(), $this->str($this->body($request), 'password'), (string) $request->ip()));
    }

    public function totpRenew(Request $request): JsonResponse
    {
        /** @var User $u */
        $u = $request->user();
        $name = (string) ($u->currentAccessToken()->name ?? '');
        $family = str_starts_with($name, 'access:') ? substr($name, 7) : null;

        return response()->json($this->auth->renewTotp($u, $this->str($this->body($request), 'password'), $family, (string) $request->ip()));
    }

    public function totpDisable(Request $request): JsonResponse
    {
        $b = $this->body($request);
        $this->auth->disableTotp($request->user(), $this->str($b, 'password'), $this->str($b, 'code'), (string) $request->ip());

        return response()->json(['ok' => true]);
    }

    public function totpConfirm(Request $request): JsonResponse
    {
        $this->auth->confirmTotp($request->user(), $this->str($this->body($request), 'code'));

        return response()->json(['ok' => true]);
    }
}
