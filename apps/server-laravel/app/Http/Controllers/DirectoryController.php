<?php

namespace App\Http\Controllers;

use App\Support\ApiException;
use App\Support\Audit;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

/**
 * Annuaire central : le gérant crée les comptes du personnel et règle l'établissement ICI (PWA, connexion 2FA) ;
 * les postes caisse les récupèrent à leur installation puis à chaque synchronisation.
 */
class DirectoryController extends Controller
{
    private const ROLES = ['cashier', 'kitchen', 'manager', 'accountant', 'admin'];

    private const ACCESS = ['cashier' => ['desktop'], 'kitchen' => ['pwa'], 'accountant' => ['pwa'], 'manager' => ['desktop', 'pwa'], 'admin' => ['desktop', 'pwa']];

    /** Réglages que le serveur peut imposer (le nom de l'imprimante, propre à chaque PC, n'en fait pas partie). */
    private const CONFIG_KEYS = ['establishment', 'receiptFooter', 'receiptWidth', 'vat', 'timeZone', 'businessDayCutoff', 'cashRoundingStep', 'discountApprovalPercent', 'mobileApprovalThreshold', 'varianceThreshold', 'usualOpening', 'printer'];

    /** PIN : PBKDF2-SHA256, lisible par le poste caisse (format « pbkdf2$sel$empreinte »). */
    public static function hashPin(string $pin): string
    {
        if (preg_match('/^\d{4,8}$/', $pin) !== 1) {
            throw new ApiException(400, 'INVALID_PIN', 'Le code PIN doit comporter 4 à 8 chiffres');
        }
        $salt = random_bytes(16);

        return 'pbkdf2$'.bin2hex($salt).'$'.hash_pbkdf2('sha256', $pin, $salt, 210000, 64, false);
    }

    private static function view(object $r): array
    {
        return ['id' => $r->id, 'name' => $r->display_name, 'role' => $r->role, 'active' => (bool) $r->active, 'access' => json_decode($r->access, true), 'hasPin' => true];
    }

    public function staff(): JsonResponse
    {
        return response()->json(['users' => DB::table('staff')->where('deleted', false)->orderByDesc('active')->orderBy('display_name')->get()->map(fn ($r) => self::view($r))]);
    }

    private function access(mixed $v, string $role): array
    {
        $a = is_array($v) ? array_values(array_unique(array_filter($v, fn ($x) => $x === 'desktop' || $x === 'pwa'))) : self::ACCESS[$role];

        return $a;
    }

    private function checkRole(Request $request, string $role): void
    {
        if (! in_array($role, self::ROLES, true)) {
            throw new ApiException(400, 'INVALID_ROLE', 'Rôle inconnu');
        }
        // seul un administrateur crée ou modifie un manager ou un administrateur
        if (in_array($role, ['admin', 'manager'], true) && $request->user()->role->value !== 'admin') {
            throw new ApiException(403, 'FORBIDDEN', 'Seul un administrateur gère les managers et administrateurs');
        }
    }

    public function createStaff(Request $request): JsonResponse
    {
        $b = $this->body($request);
        $role = $this->str($b, 'role');
        $this->checkRole($request, $role);
        $name = trim($this->str($b, 'name'));
        $id = 'srv-'.Str::lower(Str::random(16));
        DB::table('staff')->insert([
            'id' => $id, 'display_name' => mb_substr($name, 0, 150), 'role' => $role, 'pin_hash' => self::hashPin($this->str($b, 'pin')),
            'access' => json_encode($this->access($b['access'] ?? null, $role)), 'active' => true, 'created_at' => now(), 'updated_at' => now(),
        ]);
        Audit::record($request->user()->username, 'staff.create', $id.' '.$role);

        return response()->json(['id' => $id], 201);
    }

    public function updateStaff(Request $request, string $id): JsonResponse
    {
        $row = DB::table('staff')->where('id', $id)->first();
        if ($row === null || (bool) $row->deleted) {
            throw new ApiException(404, 'NOT_FOUND', 'Compte inconnu');
        }
        $b = $this->body($request);
        $role = isset($b['role']) && is_string($b['role']) ? $b['role'] : $row->role;
        $this->checkRole($request, $role);
        $this->checkRole($request, $row->role); // un gérant ne peut pas toucher à un compte manager/admin existant
        // toujours après la dernière version connue (au moins une seconde) : une date poussée par une caisse dont l'horloge avance
        // ne doit pas faire passer ce changement pour « plus ancien » (la caisse remettrait alors l'ancien PIN)
        $last = \Illuminate\Support\Carbon::parse($row->updated_at, 'UTC')->addSecond();
        $upd = ['role' => $role, 'updated_at' => now()->greaterThan($last) ? now() : $last];
        if (isset($b['name']) && is_string($b['name']) && trim($b['name']) !== '') {
            $upd['display_name'] = mb_substr(trim($b['name']), 0, 150);
        }
        if (isset($b['active'])) {
            if (! (bool) $b['active'] && ($row->role === 'admin' || $role === 'admin')) {
                throw new ApiException(409, 'ADMIN_PROTECTED', "Le compte Administrateur ne peut pas être désactivé");
            }
            $upd['active'] = (bool) $b['active'];
        }
        if (array_key_exists('access', $b)) {
            $upd['access'] = json_encode($this->access($b['access'], $role));
        }
        if (isset($b['pin']) && is_string($b['pin']) && $b['pin'] !== '') {
            $upd['pin_hash'] = self::hashPin($b['pin']);
        }
        DB::table('staff')->where('id', $id)->update($upd);
        Audit::record($request->user()->username, 'staff.update', $id);

        return response()->json(['ok' => true]);
    }

    /**
     * Suppression d'un membre (administrateur seulement). La ligne reste marquée « supprimée » : elle disparaît de l'équipe,
     * ne se connecte plus nulle part, et les caisses l'appliquent à leur prochaine synchronisation (une caisse ne peut pas la faire revivre).
     */
    public function removeStaff(Request $request, string $id): JsonResponse
    {
        if ($request->user()->role->value !== 'admin') {
            throw new ApiException(403, 'FORBIDDEN', 'Seul un administrateur supprime un compte');
        }
        $row = DB::table('staff')->where('id', $id)->first();
        if ($row === null || (bool) $row->deleted) {
            throw new ApiException(404, 'NOT_FOUND', 'Compte inconnu');
        }
        if ($row->role === 'admin') {
            throw new ApiException(409, 'ADMIN_PROTECTED', 'Le compte Administrateur ne peut pas être supprimé');
        }
        $last = \Illuminate\Support\Carbon::parse($row->updated_at, 'UTC')->addSecond();
        DB::transaction(function () use ($id, $last): void {
            DB::table('staff')->where('id', $id)->update(['active' => false, 'deleted' => true, 'access' => '[]', 'updated_at' => now()->greaterThan($last) ? now() : $last]);
            // session en ligne éventuelle liée à ce membre : coupée
            \App\Models\User::where('staff_id', $id)->get()->each(fn ($u) => $u->tokens()->delete());
        });
        Audit::record($request->user()->username, 'staff.remove', $id);

        return response()->json(['ok' => true]);
    }

    /**
     * Poste caisse → serveur : comptes créés ou modifiés sur le PC. Le plus récent gagne (updatedAt) ; un compte supprimé ne revient jamais.
     * Un compte reçu garde l'horodatage du poste : le renvoyer au poste ne provoque pas d'aller-retour.
     */
    public function pushStaff(Request $request): JsonResponse
    {
        $b = $this->body($request);
        $users = $b['users'] ?? null;
        if (! is_array($users) || ! array_is_list($users) || count($users) > 500) {
            throw new ApiException(400, 'INVALID_BODY', '« users » (liste) attendu');
        }
        $applied = 0;
        foreach ($users as $u) {
            if (! is_array($u) || ! is_string($u['id'] ?? null) || preg_match('/^[A-Za-z0-9_-]{1,64}$/', $u['id']) !== 1
                || ! is_string($u['name'] ?? null) || trim($u['name']) === '' || ! in_array($u['role'] ?? null, self::ROLES, true)
                || ! is_string($u['pinHash'] ?? null) || $u['pinHash'] === '' || strlen($u['pinHash']) > 300 || ! is_string($u['updatedAt'] ?? null)) {
                continue;
            }
            $at = \Illuminate\Support\Carbon::parse($u['updatedAt'])->utc();
            $cur = DB::table('staff')->where('id', $u['id'])->first();
            if ($cur !== null && (bool) $cur->deleted) {
                continue; // supprimé en ligne : définitif
            }
            if ($cur !== null && \Illuminate\Support\Carbon::parse($cur->updated_at, 'UTC')->gte($at->copy()->startOfSecond())) { // à la seconde : le serveur ne garde pas les millisecondes
                continue;
            }
            $row = ['display_name' => mb_substr(trim($u['name']), 0, 150), 'role' => $u['role'], 'pin_hash' => $u['pinHash'], 'access' => json_encode(array_values(array_filter((array) ($u['access'] ?? []), fn ($x) => $x === 'desktop' || $x === 'pwa'))), 'active' => (bool) ($u['active'] ?? true) && ($u['deleted'] ?? false) !== true, 'deleted' => ($u['deleted'] ?? false) === true, 'updated_at' => $at];
            if ($cur === null) {
                DB::table('staff')->insert($row + ['id' => $u['id'], 'created_at' => $at]);
            } else {
                DB::table('staff')->where('id', $u['id'])->update($row);
            }
            $applied++;
        }

        return response()->json(['applied' => $applied]);
    }

    /** Poste caisse → serveur : réglages modifiés sur le PC (le plus récent gagne). */
    public function pushConfig(Request $request): JsonResponse
    {
        $b = $this->body($request);
        $settings = is_array($b['settings'] ?? null) ? $b['settings'] : null;
        if ($settings === null || ! is_string($b['updatedAt'] ?? null)) {
            throw new ApiException(400, 'INVALID_BODY', '« settings » et « updatedAt » requis');
        }
        $clean = $this->cleanConfig($settings);
        $at = \Illuminate\Support\Carbon::parse($b['updatedAt'])->utc();
        $cur = DB::table('server_settings')->where('id', 1)->first();
        if ($cur !== null && $cur->updated_at !== null && \Illuminate\Support\Carbon::parse($cur->updated_at, 'UTC')->gte($at)) {
            return response()->json(['applied' => false]);
        }
        DB::table('server_settings')->updateOrInsert(['id' => 1], ['payload' => json_encode($clean, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), 'version' => ($cur->version ?? 0) + 1, 'updated_at' => $at]);

        return response()->json(['applied' => true]);
    }

    private function cleanConfig(array $in): array
    {
        $clean = array_intersect_key($in, array_flip(self::CONFIG_KEYS));
        if (isset($clean['printer']) && is_array($clean['printer'])) {
            $clean['printer'] = array_intersect_key($clean['printer'], array_flip(['style', 'logoGap', 'logoSize']));
        }
        if (empty($clean['establishment']['name'] ?? null)) {
            throw new ApiException(400, 'INVALID_BODY', 'Le nom de l\'établissement est obligatoire');
        }

        return $clean;
    }

    public function config(): JsonResponse
    {
        $row = DB::table('server_settings')->where('id', 1)->first();

        return response()->json(['settings' => $row === null ? null : json_decode($row->payload, true), 'version' => $row->version ?? 0]);
    }

    public function updateConfig(Request $request): JsonResponse
    {
        $b = $this->body($request);
        $in = is_array($b['settings'] ?? null) ? $b['settings'] : $b;
        $clean = $this->cleanConfig($in);
        $json = json_encode($clean, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        $cur = DB::table('server_settings')->where('id', 1)->first();
        DB::table('server_settings')->updateOrInsert(['id' => 1], ['payload' => $json, 'version' => ($cur->version ?? 0) + 1, 'updated_at' => now()]);
        Audit::record($request->user()->username, 'config.update', 'v'.(($cur->version ?? 0) + 1));

        return response()->json(['settings' => $clean, 'version' => ($cur->version ?? 0) + 1]);
    }
}
