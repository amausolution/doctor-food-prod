<?php

namespace App\Http\Middleware;

use App\Models\User;
use App\Support\ApiException;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * role:admin,manager — le compte doit être actif et avoir un de ces rôles (sans paramètre : tout rôle autorisé sur la PWA).
 * Le rôle et l'état « actif » sont relus en base à chaque requête : une désactivation agit immédiatement.
 */
class RequireRole
{
    public function handle(Request $request, Closure $next, string ...$roles): Response
    {
        $user = $request->user();
        if (! $user instanceof User || ! $user->active) {
            throw new ApiException(401, 'UNAUTHENTICATED', 'Session invalide ou compte désactivé');
        }
        if (! app(\App\Services\AuthService::class)->staffUserValid($user)) {
            throw new ApiException(401, 'UNAUTHENTICATED', 'Session invalide ou compte désactivé');
        }
        if (! $user->role->canUsePwa() || ($roles !== [] && ! in_array($user->role->value, $roles, true))) {
            throw new ApiException(403, 'FORBIDDEN', 'Droits insuffisants');
        }

        return $next($request);
    }
}
