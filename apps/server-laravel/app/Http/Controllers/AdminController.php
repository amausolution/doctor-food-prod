<?php

namespace App\Http\Controllers;

use App\Models\Device;
use App\Models\User;
use App\Services\AuthService;
use App\Services\PairingService;
use App\Services\SyncService;
use App\Support\ApiException;
use App\Support\Audit;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class AdminController extends Controller
{
    public function __construct(
        private readonly AuthService $auth,
        private readonly PairingService $pairing,
        private readonly SyncService $sync,
    ) {}

    public function users(): JsonResponse
    {
        $users = User::whereNull('staff_id')->orderBy('username')->get()->map(fn (User $u) => [
            'id' => $u->id, 'username' => $u->username, 'display_name' => $u->display_name, 'role' => $u->role->value,
            'totp_enabled' => $u->totp_enabled, 'active' => $u->active, 'created_at' => $u->created_at?->utc()->format('c'),
        ]);

        return response()->json(['users' => $users]);
    }

    public function createUser(Request $request): JsonResponse
    {
        $b = $this->body($request);
        $user = $this->auth->createUser(
            $this->str($b, 'username'),
            isset($b['displayName']) && is_string($b['displayName']) ? $b['displayName'] : '',
            $this->str($b, 'role'),
            $this->str($b, 'password'),
            $request->user()->username,
        );

        return response()->json(['id' => $user->id, 'username' => $user->username, 'role' => $user->role->value], 201);
    }

    public function setActive(Request $request, string $id): JsonResponse
    {
        $b = $this->body($request);
        if (! isset($b['active']) || ! is_bool($b['active'])) {
            throw new ApiException(400, 'INVALID_BODY', '« active » booléen requis');
        }
        if ($id === $request->user()->id && $b['active'] === false) {
            throw new ApiException(409, 'CANNOT_DEACTIVATE_SELF', 'Vous ne pouvez pas désactiver votre propre compte');
        }
        if ($b['active'] === false && \App\Models\User::where('id', $id)->where('role', \App\Enums\Role::Admin->value)->exists()) {
            throw new ApiException(409, 'ADMIN_PROTECTED', 'Le compte Administrateur ne peut pas être désactivé');
        }
        $this->auth->setActive($id, $b['active'], $request->user()->username);

        return response()->json(['ok' => true]);
    }

    public function sessions(Request $request): JsonResponse
    {
        $name = $request->user()->currentAccessToken()->name ?? '';
        $mine = str_starts_with($name, 'access:') ? substr($name, 7) : null;

        return response()->json(['sessions' => $this->auth->sessions($mine)]);
    }

    public function revokeSession(Request $request, string $id): JsonResponse
    {
        $this->auth->revokeSession($id, $request->user()->username);

        return response()->json(['ok' => true]);
    }

    public function untrustSession(Request $request, string $id): JsonResponse
    {
        $this->auth->untrust($id, $request->user()->username);

        return response()->json(['ok' => true]);
    }

    public function revokeAllSessions(Request $request): JsonResponse
    {
        $name = $request->user()->currentAccessToken()->name ?? '';
        $mine = str_starts_with($name, 'access:') ? substr($name, 7) : null;

        return response()->json(['ok' => true, 'revoked' => $this->auth->revokeAllSessions($mine, $request->user()->username)]);
    }

    public function resetTotp(Request $request, string $id): JsonResponse
    {
        $this->auth->resetTotp($id, $request->user()->username);

        return response()->json(['ok' => true]);
    }

    public function pairingCode(Request $request): JsonResponse
    {
        return response()->json($this->pairing->createCode($this->str($this->body($request), 'kind'), $request->user()->id), 201);
    }

    /** Journal d'activité du serveur (en lecture seule, jamais effaçable), du plus récent au plus ancien. */
    public function audit(Request $request): JsonResponse
    {
        $limit = min(1000, max(1, (int) $request->query('limit', 300)));
        $rows = \Illuminate\Support\Facades\DB::table('audit_logs')->orderByDesc('id')->limit($limit)->get()->map(static fn ($r): array => [
            'id' => 'srv-'.$r->id, 'at' => \Illuminate\Support\Carbon::parse($r->at, 'UTC')->format('Y-m-d\\TH:i:s.v\\Z'), 'actor' => $r->actor, 'action' => $r->action,
            'entity' => '', 'entityId' => '', 'detail' => $r->detail, 'source' => 'serveur',
        ])->all();

        return response()->json(['entries' => $rows]);
    }

    /** Ce que la personne connectée a vidé ou supprimé dans ses notifications. */
    public function notificationPrefs(Request $request): JsonResponse
    {
        $p = \Illuminate\Support\Facades\DB::table('notification_prefs')->where('user_id', (string) $request->user()->id)->first();

        return response()->json(['clearedAt' => $p?->cleared_at, 'dismissed' => $p?->dismissed ? json_decode($p->dismissed, true) : []]);
    }

    public function saveNotificationPrefs(Request $request): JsonResponse
    {
        $b = $this->body($request);
        $uid = (string) $request->user()->id;
        $cur = \Illuminate\Support\Facades\DB::table('notification_prefs')->where('user_id', $uid)->first();
        $dismissed = $cur?->dismissed ? json_decode($cur->dismissed, true) : [];
        $cleared = $cur?->cleared_at;
        if (($b['action'] ?? null) === 'clear') {
            $cleared = now()->format('Y-m-d\\TH:i:s.v\\Z');
            $dismissed = [];
        } elseif (($b['action'] ?? null) === 'dismiss' && is_string($b['id'] ?? null) && preg_match('/^[A-Za-z0-9:_-]{1,80}$/', $b['id']) === 1) {
            $dismissed = array_slice(array_values(array_unique([...$dismissed, $b['id']])), -500);
        } else {
            throw new ApiException(400, 'BAD_REQUEST', 'Action inconnue');
        }
        \Illuminate\Support\Facades\DB::table('notification_prefs')->updateOrInsert(['user_id' => $uid], ['cleared_at' => $cleared, 'dismissed' => json_encode($dismissed), 'updated_at' => now(), 'created_at' => now()]);

        return response()->json(['ok' => true]);
    }

    public function devices(): JsonResponse
    {
        $devices = Device::orderBy('created_at')->get()->map(fn (Device $d) => [
            'id' => $d->id, 'name' => $d->name, 'kind' => $d->kind, 'paired_at' => $d->created_at?->utc()->format('c'),
            'revoked_at' => $d->revoked_at?->utc()->format('c'), 'last_seen_at' => $d->last_seen_at?->utc()->format('c'), 'first_sync_at' => $d->first_sync_at?->utc()->format('c'),
        ]);

        return response()->json(['devices' => $devices]);
    }

    public function revokeDevice(Request $request, string $id): JsonResponse
    {
        $this->pairing->revoke($id);
        Audit::record($request->user()->username, 'device.revoke', $id);

        return response()->json(['ok' => true]);
    }

    public function syncOverview(): JsonResponse
    {
        return response()->json($this->sync->overview());
    }
}
