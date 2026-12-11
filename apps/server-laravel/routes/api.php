<?php

use App\Http\Controllers\AdminController;
use App\Http\Controllers\AuthController;
use App\Http\Controllers\BackupController;
use App\Http\Controllers\CommandController;
use App\Http\Controllers\DeviceController;
use App\Http\Controllers\CatalogController;
use App\Http\Controllers\DirectoryController;
use App\Http\Controllers\StockController;
use App\Http\Controllers\HealthController;
use App\Http\Controllers\KitchenLinkController;
use App\Http\Controllers\RemoteController;
use App\Http\Controllers\SyncController;
use Illuminate\Support\Facades\Route;

// Contrat figé avec la caisse et la PWA : mêmes chemins, mêmes JSON, mêmes codes d'erreur.
Route::get('/health', HealthController::class);

// Connexion PWA
Route::post('/auth/login', [AuthController::class, 'login']);
Route::post('/auth/kitchen-link', [KitchenLinkController::class, 'exchange']);
Route::get('/auth/kitchen-operators', [KitchenLinkController::class, 'operators']);
Route::post('/auth/kitchen-pin', [KitchenLinkController::class, 'pinLogin']);
Route::post('/auth/refresh', [AuthController::class, 'refresh']);
Route::post('/auth/logout', [AuthController::class, 'logout']);

Route::middleware(['auth:sanctum', 'abilities:access', 'role'])->get('/me', [AuthController::class, 'me']);
Route::middleware(['auth:sanctum', 'abilities:access', 'role'])->post('/auth/password', [AuthController::class, 'changePassword']);
Route::middleware(['auth:sanctum', 'abilities:access', 'role'])->post('/auth/totp/show', [AuthController::class, 'totpShow']);
Route::middleware(['auth:sanctum', 'abilities:access', 'role'])->post('/auth/totp/renew', [AuthController::class, 'totpRenew']);
Route::middleware(['auth:sanctum', 'abilities:access', 'role'])->post('/auth/totp/disable', [AuthController::class, 'totpDisable']);
Route::middleware(['auth:sanctum', 'abilities:access', 'role'])->post('/auth/username', [AuthController::class, 'changeUsername']);

// Activation de la 2FA : session normale OU jeton d'activation (10 min) délivré après un mot de passe valide
Route::middleware(['auth:sanctum', 'ability:access,totp-setup', 'role'])->group(function (): void {
    Route::post('/auth/totp/setup', [AuthController::class, 'totpSetup']);
    Route::post('/auth/totp/confirm', [AuthController::class, 'totpConfirm']);
});

// Postes (caisse, cuisine)
Route::post('/devices/pair', [DeviceController::class, 'pair']);
Route::middleware('device')->group(function (): void {
    Route::post('/sync/push', [SyncController::class, 'push']);
    Route::get('/sync/pull', [SyncController::class, 'pull']);
    // Sauvegarde complète de la base du poste (copie hors du PC) et restauration sur un nouveau poste
    Route::put('/sync/backup', [BackupController::class, 'store']);
    Route::get('/sync/backups', [BackupController::class, 'index']);
    Route::get('/sync/backup/latest', [BackupController::class, 'latest']);
    Route::get('/sync/config', [BackupController::class, 'config']);
    // Annuaire dans le sens poste → serveur (comptes et réglages créés ou modifiés sur le PC)
    Route::put('/sync/staff', [DirectoryController::class, 'pushStaff']);
    Route::put('/sync/config', [DirectoryController::class, 'pushConfig']);
    // Décisions du gérant prises à distance, appliquées par la caisse
    Route::get('/sync/commands', [CommandController::class, 'pending']);
    Route::post('/sync/commands/{id}/result', [CommandController::class, 'result'])->where('id', '[a-z0-9]{32}');
    // Instantanés pour le suivi à distance du gérant
    Route::put('/sync/snapshot', [RemoteController::class, 'publish']);
});

// Administration (PWA)
Route::middleware(['auth:sanctum', 'abilities:access'])->prefix('admin')->group(function (): void {
    Route::middleware('role:admin,manager')->group(function (): void {
        Route::get('/users', [AdminController::class, 'users']);
        Route::get('/devices', [AdminController::class, 'devices']);
        Route::get('/sync', [AdminController::class, 'syncOverview']);
        // Annuaire central : comptes du personnel (PIN) et configuration de l'établissement
        Route::get('/staff', [DirectoryController::class, 'staff']);
        Route::post('/staff', [DirectoryController::class, 'createStaff']);
        Route::put('/staff/{id}', [DirectoryController::class, 'updateStaff'])->where('id', '[A-Za-z0-9_-]{1,64}');
        Route::get('/config', [DirectoryController::class, 'config']);
        Route::put('/config', [DirectoryController::class, 'updateConfig']);
        // Catalogue central : menu et articles de stock créés ici, appliqués par chaque caisse à sa prochaine synchronisation
        Route::get('/stock', [StockController::class, 'stock']);
        Route::get('/stock/movements', [StockController::class, 'movements']);
        Route::post('/stock/receive', [StockController::class, 'createPurchase']);
        Route::get('/suppliers', [StockController::class, 'suppliers']);
        Route::post('/suppliers', [StockController::class, 'saveSupplier']);
        Route::put('/suppliers/{id}', [StockController::class, 'saveSupplier'])->where('id', '[A-Za-z0-9_-]{1,64}');
        Route::delete('/suppliers/{id}', [StockController::class, 'removeSupplier'])->where('id', '[A-Za-z0-9_-]{1,64}');
        // la PWA en ligne n'envoie que GET, POST et PUT (CORS, hébergement) : la suppression passe aussi par POST
        Route::post('/suppliers/{id}/remove', [StockController::class, 'removeSupplier'])->where('id', '[A-Za-z0-9_-]{1,64}');
        Route::get('/audit', [AdminController::class, 'audit']);
        Route::get('/notification-prefs', [AdminController::class, 'notificationPrefs']);
        Route::post('/notification-prefs', [AdminController::class, 'saveNotificationPrefs']);
        Route::get('/supplier-accounts', [StockController::class, 'supplierAccounts']);
        Route::get('/suppliers/{id}/ledger', [StockController::class, 'supplierLedger'])->where('id', '[A-Za-z0-9_-]{1,64}');
        Route::post('/suppliers/{id}/payments', [StockController::class, 'addSupplierPayment'])->where('id', '[A-Za-z0-9_-]{1,64}');
        Route::get('/purchases', [StockController::class, 'purchases']);
        Route::get('/purchases/{id}', [StockController::class, 'purchase'])->where('id', '[A-Za-z0-9_-]{1,64}');
        Route::post('/purchases', [StockController::class, 'createPurchase']);
        Route::get('/catalog', [CatalogController::class, 'show']);
        Route::put('/catalog/{type}/{id}', [CatalogController::class, 'save'])->where('type', 'categories|items|recipes|stock-items')->where('id', '[A-Za-z0-9_-]{1,64}');
        // Décisions à distance (ex. valider ou rejeter une sortie d'espèces) : la caisse les applique à sa prochaine synchronisation
        Route::get('/kitchen-links', [KitchenLinkController::class, 'index']);
        Route::post('/kitchen-links', [KitchenLinkController::class, 'store']);
        Route::post('/kitchen-links/{id}/revoke', [KitchenLinkController::class, 'revoke'])->where('id', '[a-f0-9]{32}');
    });
    // Commandes à distance : gérants (tout) et cuisine (seulement l'avancement des commandes et les ruptures)
    Route::middleware('role:admin,manager,kitchen')->post('/commands', [CommandController::class, 'store']);
    Route::middleware('role:admin')->group(function (): void {
        Route::post('/users', [AdminController::class, 'createUser']);
        Route::post('/users/{id}/active', [AdminController::class, 'setActive'])->where('id', '[a-f0-9]{32}');
        Route::post('/users/{id}/reset-totp', [AdminController::class, 'resetTotp'])->where('id', '[a-f0-9]{32}');
        Route::get('/sessions', [AdminController::class, 'sessions']);
        Route::post('/sessions/revoke-all', [AdminController::class, 'revokeAllSessions']);
        Route::post('/sessions/{id}/untrust', [AdminController::class, 'untrustSession'])->where('id', '[a-f0-9]{32}');
        Route::post('/sessions/{id}/revoke', [AdminController::class, 'revokeSession'])->where('id', '[a-f0-9]{32}');
        Route::post('/devices/pairing-code', [AdminController::class, 'pairingCode']);
        Route::post('/devices/{id}/revoke', [AdminController::class, 'revokeDevice'])->where('id', '[a-f0-9]{32}');
        // remise à zéro avant la production : activité, équipe et appareils effacés ; admin, menu et réglages gardés
        Route::post('/reset', [\App\Http\Controllers\ResetController::class, 'reset']);
    });
});

// Suivi à distance (PWA du gérant, connexion avec 2FA) : lecture seule des instantanés publiés par la caisse
Route::middleware(['auth:sanctum', 'abilities:access', 'role:admin,manager,accountant'])->prefix('remote')->group(function (): void {
    Route::get('/status', [RemoteController::class, 'status']);
    Route::get('/events', [RemoteController::class, 'deviceEvents']);
});
Route::middleware(['auth:sanctum', 'abilities:access', 'role:admin,manager,kitchen'])->get('/kitchen/stock', [StockController::class, 'kitchenStock']);

// Instantanés : la cuisine n'accède qu'aux siens (« kitchen », « kitchen-outages »)
Route::middleware(['auth:sanctum', 'abilities:access', 'role:admin,manager,accountant,kitchen'])->get('/remote/s/{key}', [RemoteController::class, 'show'])->where('key', '[A-Za-z0-9:_.\-]{1,120}');
