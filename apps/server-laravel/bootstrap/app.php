<?php

use App\Http\Middleware\DeviceAuth;
use App\Http\Middleware\LimitBodySize;
use App\Http\Middleware\RequireRole;
use App\Http\Middleware\SecurityHeaders;
use App\Support\ApiException;
use Illuminate\Auth\AuthenticationException;
use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Foundation\Configuration\Middleware;
use Illuminate\Http\Request;
use Illuminate\Http\Exceptions\ThrottleRequestsException;
use Illuminate\Validation\ValidationException;
use Laravel\Sanctum\Exceptions\MissingAbilityException;
use Laravel\Sanctum\Http\Middleware\CheckAbilities;
use Laravel\Sanctum\Http\Middleware\CheckForAnyAbility;
use Symfony\Component\HttpFoundation\Exception\BadRequestException;
use Symfony\Component\HttpFoundation\Exception\JsonException;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;
use Symfony\Component\HttpKernel\Exception\MethodNotAllowedHttpException;
use Symfony\Component\HttpKernel\Exception\NotFoundHttpException;

/** Réponse d'erreur au format du contrat : {"error":{"code":…,"message":…}}. */
$error = static fn (int $status, string $code, string $message, array $headers = [], array $extra = []) => response()->json(
    ['error' => ['code' => $code, 'message' => $message] + $extra],
    $status,
    $headers,
);

return Application::configure(basePath: dirname(__DIR__))
    ->withRouting(
        // L'API est à la racine (/auth/login, /sync/push…), sans préfixe « /api » : contrat figé avec la caisse.
        api: __DIR__.'/../routes/api.php',
        apiPrefix: '',
        commands: __DIR__.'/../routes/console.php',
    )
    ->withMiddleware(function (Middleware $middleware): void {
        $middleware->alias([
            'role' => RequireRole::class,
            'device' => DeviceAuth::class,
            'abilities' => CheckAbilities::class,
            'ability' => CheckForAnyAbility::class,
        ]);
        // API pure : jamais de redirection vers une page « login » (sinon 500 quand le client n'envoie pas Accept: application/json).
        $middleware->redirectGuestsTo(fn () => null);
        $middleware->api(prepend: [LimitBodySize::class], append: [SecurityHeaders::class]);
        // Ne faire confiance à un proxy que si on le déclare : sinon l'adresse IP (et la limitation de débit) se falsifie.
        $proxies = array_values(array_filter(array_map('trim', explode(',', (string) env('TRUSTED_PROXIES', '')))));
        if ($proxies !== []) {
            $middleware->trustProxies(at: $proxies === ['*'] ? '*' : $proxies);
        }
    })
    ->withExceptions(function (Exceptions $exceptions) use ($error): void {
        $exceptions->shouldRenderJsonWhen(fn (Request $request) => true);
        $exceptions->dontReport([ApiException::class]);
        $exceptions->render(fn (ApiException $e) => $error($e->status, $e->errorCode, $e->getMessage(), $e->headers, $e->extra));
        // Laravel convertit les exceptions d'autorisation en 403 AVANT les règles d'affichage : on les transforme en amont.
        // Un jeton qui n'a pas la bonne habilitation (ex. jeton d'activation 2FA sur /admin) est une session invalide : 401.
        $exceptions->map(MissingAbilityException::class, fn (MissingAbilityException $e) => new ApiException(401, 'UNAUTHENTICATED', 'Session invalide ou expirée'));
        $exceptions->render(fn (AuthenticationException $e) => $error(401, 'UNAUTHENTICATED', 'Authentification requise'));
        $exceptions->render(fn (ValidationException $e) => $error(400, 'INVALID_BODY', (string) collect($e->errors())->flatten()->first()));
        $exceptions->render(fn (ThrottleRequestsException $e) => $error(429, 'TOO_MANY_REQUESTS', 'Trop de requêtes', $e->getHeaders()));
        $exceptions->render(fn (JsonException|BadRequestException $e) => $error(400, 'INVALID_JSON', 'Corps JSON (objet) attendu'));
        $exceptions->render(fn (NotFoundHttpException $e) => $error(404, 'NOT_FOUND', 'Route inconnue'));
        $exceptions->render(fn (MethodNotAllowedHttpException $e) => $error(405, 'METHOD_NOT_ALLOWED', 'Méthode non autorisée'));
        $exceptions->render(function (Throwable $e) use ($error) {
            if ($e instanceof HttpExceptionInterface) {
                return $error($e->getStatusCode(), 'HTTP_'.$e->getStatusCode(), $e->getMessage() ?: 'Erreur', $e->getHeaders());
            }

            // Aucun détail interne (chemins, SQL, pile) : l'erreur est journalisée, pas affichée.
            return $error(500, 'INTERNAL_ERROR', config('app.debug') ? $e->getMessage() : 'Erreur interne');
        });
    })->create();
