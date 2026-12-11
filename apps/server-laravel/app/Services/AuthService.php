<?php

namespace App\Services;

use App\Enums\Role;
use App\Models\RefreshToken;
use App\Models\TrustedDevice;
use App\Models\User;
use App\Support\ApiException;
use App\Support\Audit;
use App\Support\PasswordPolicy;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\RateLimiter;
use PragmaRX\Google2FA\Google2FA;

/**
 * Connexion PWA (admin, manager, cuisine, comptable) : Argon2id, 2FA TOTP obligatoire pour admin/manager,
 * jeton d'accès Sanctum court (15 min) + jeton de renouvellement rotatif avec détection de rejeu,
 * verrouillage anti force brute. Les caissiers ne se connectent JAMAIS à la PWA.
 */
class AuthService
{
    private static ?string $dummyHash = null;

    public function __construct(private readonly Google2FA $google2fa) {}

    // ───────── Utilisateurs ─────────

    public function createUser(string $username, string $displayName, string $role, string $password, string $actor): User
    {
        $username = mb_strtolower(trim($username));
        if (preg_match('/^[a-z0-9._-]{3,50}$/', $username) !== 1) {
            throw new ApiException(422, 'INVALID_USERNAME', 'Identifiant : 3 à 50 caractères (lettres, chiffres, . _ -)');
        }
        $roleEnum = Role::tryFrom($role);
        if ($roleEnum === null) {
            throw new ApiException(422, 'INVALID_ROLE', 'Rôle inconnu');
        }
        $errors = PasswordPolicy::errors($password, $username);
        if ($errors !== []) {
            throw new ApiException(422, 'WEAK_PASSWORD', 'Mot de passe refusé : '.implode(', ', $errors));
        }
        try {
            $user = User::create([
                'username' => $username,
                'display_name' => trim($displayName) !== '' ? trim($displayName) : $username,
                'role' => $roleEnum,
                'password' => $password,
            ]);
        } catch (UniqueConstraintViolationException) {
            throw new ApiException(409, 'USERNAME_TAKEN', 'Identifiant déjà utilisé');
        }
        Audit::record($actor, 'user.create', "$username ($role)");

        return $user;
    }

    public function setActive(string $userId, bool $active, string $actor): void
    {
        $user = User::find($userId) ?? throw new ApiException(404, 'USER_NOT_FOUND', 'Utilisateur introuvable');
        $user->active = $active;
        $user->save();
        if (! $active) {
            $this->revokeEverything($user);
        }
        Audit::record($actor, $active ? 'user.activate' : 'user.deactivate', $userId);
    }

    public function resetTotp(string $userId, string $actor): void
    {
        $user = User::find($userId) ?? throw new ApiException(404, 'USER_NOT_FOUND', 'Utilisateur introuvable');
        $user->forceFill(['totp_secret' => null, 'totp_enabled' => false, 'totp_last_step' => 0])->save();
        $this->revokeEverything($user);
        Audit::record($actor, 'user.reset_totp', $userId);
    }

    private function revokeEverything(User $user): void
    {
        RefreshToken::where('user_id', $user->id)->whereNull('revoked_at')->update(['revoked_at' => now(), 'revoke_reason' => 'admin']);
        $user->tokens()->delete();
        TrustedDevice::where('user_id', $user->id)->whereNull('revoked_at')->update(['revoked_at' => now()]);
    }

    /**
     * Sessions ouvertes (une par famille de jetons) : appareil, adresse, ouverture, dernière activité.
     *
     * @return list<array<string,mixed>>
     */
    public function sessions(?string $currentFamily = null): array
    {
        $rows = RefreshToken::whereNull('revoked_at')->whereNull('used_at')->where('expires_at', '>', now())->orderByDesc('updated_at')->get();
        $users = User::whereIn('id', $rows->pluck('user_id')->unique())->get()->keyBy('id');
        $trusted = TrustedDevice::whereNull('revoked_at')->where('expires_at', '>', now())->pluck('family_id')->filter()->flip();

        return $rows->map(fn (RefreshToken $r) => [
            'id' => $r->family_id,
            'user' => $users[$r->user_id]->display_name ?? '?',
            'username' => $users[$r->user_id]->username ?? '?',
            'role' => $users[$r->user_id]->role->value ?? '',
            'ip' => $r->ip,
            'device' => self::deviceLabel($r->user_agent),
            'started_at' => ($r->session_started_at ?? $r->created_at)?->utc()->format('c'),
            'last_seen_at' => $r->created_at?->utc()->format('c'),
            'trusted' => $trusted->has($r->family_id),
            'current' => $currentFamily !== null && $r->family_id === $currentFamily,
        ])->values()->all();
    }

    public function revokeSession(string $family, string $actor): void
    {
        $row = RefreshToken::where('family_id', $family)->first() ?? throw new ApiException(404, 'SESSION_NOT_FOUND', 'Session introuvable');
        RefreshToken::where('family_id', $family)->whereNull('revoked_at')->update(['revoked_at' => now(), 'revoke_reason' => 'admin']);
        User::find($row->user_id)?->tokens()->where('name', 'access:'.$family)->delete();
        TrustedDevice::where('family_id', $family)->whereNull('revoked_at')->update(['revoked_at' => now()]);
        Audit::record($actor, 'session.revoke', $family);
    }

    /** Coupe toutes les sessions sauf celle de l'administrateur qui agit. */
    public function revokeAllSessions(?string $exceptFamily, string $actor): int
    {
        $families = RefreshToken::whereNull('revoked_at')->when($exceptFamily, fn ($q) => $q->where('family_id', '!=', $exceptFamily))->distinct()->pluck('family_id');
        foreach ($families as $f) {
            $this->revokeSession($f, $actor);
        }

        return $families->count();
    }

    private static function deviceLabel(?string $ua): string
    {
        if ($ua === null || $ua === '') {
            return 'Appareil inconnu';
        }
        $os = match (true) {
            str_contains($ua, 'iPhone') => 'iPhone',
            str_contains($ua, 'iPad') => 'iPad',
            str_contains($ua, 'Android') => 'Android',
            str_contains($ua, 'Windows') => 'Windows',
            str_contains($ua, 'Mac OS') => 'Mac',
            str_contains($ua, 'Linux') => 'Linux',
            default => 'Appareil',
        };
        $br = match (true) {
            str_contains($ua, 'Edg/') => 'Edge',
            str_contains($ua, 'Firefox') => 'Firefox',
            str_contains($ua, 'Chrome') => 'Chrome',
            str_contains($ua, 'Safari') => 'Safari',
            default => '',
        };

        return trim("$os $br");
    }

    // ───────── Connexion ─────────

    /** @return array<string,mixed> */
    public function login(string $username, string $password, ?string $totp, string $ip, ?string $userAgent = null, ?string $trustToken = null, bool $trust = false): array
    {
        $username = mb_strtolower(trim($username));
        $cfg = config('fastfood.login');
        $userKey = 'login:u:'.$username;
        $ipKey = 'login:ip:'.$ip;
        if (RateLimiter::tooManyAttempts($userKey, $cfg['max_per_user']) || RateLimiter::tooManyAttempts($ipKey, $cfg['max_per_ip'])) {
            $retry = max(RateLimiter::availableIn($userKey), RateLimiter::availableIn($ipKey));
            throw new ApiException(429, 'TOO_MANY_ATTEMPTS', 'Trop de tentatives, réessayez plus tard', ['Retry-After' => (string) $retry]);
        }
        $user = User::where('username', $username)->first();
        // Même coût que le compte existe ou non : pas d'énumération de comptes par le temps de réponse.
        $valid = Hash::check($password, $user?->password ?? self::dummyHash()) && $user !== null && $user->active;
        if (! $valid) {
            RateLimiter::hit($userKey, $cfg['window']);
            RateLimiter::hit($ipKey, $cfg['window']);
            Audit::record($username, 'login.failed', $ip);
            throw new ApiException(401, 'INVALID_CREDENTIALS', 'Identifiant ou mot de passe incorrect');
        }
        if (! $user->role->canUsePwa()) {
            Audit::record($username, 'login.refused_role', $user->role->value);
            throw new ApiException(403, 'ROLE_NOT_ALLOWED', 'Ce compte ne peut pas se connecter à la PWA');
        }
        $viaTrust = false;
        $needsCode = false;
        if ($user->totp_enabled) { // double authentification facultative : seulement si le compte l'a activée
            if (! $user->totp_enabled) {
                $user->tokens()->where('name', 'totp-setup')->delete();
                $setup = $user->createToken('totp-setup', ['totp-setup'], now()->addMinutes(10))->plainTextToken;
                throw new ApiException(403, 'TOTP_ENROLLMENT_REQUIRED', 'Activez la double authentification pour continuer', [], ['setupToken' => $setup]);
            }
            $viaTrust = $trustToken !== null && $this->findTrust($user, $trustToken) !== null;
            if (! $viaTrust) {
                $needsCode = true;
                if ($totp === null || $totp === '') {
                    throw new ApiException(401, 'TOTP_REQUIRED', 'Code de double authentification requis');
                }
                $step = $this->verifyTotp($user, $totp, $user->totp_last_step);
                if ($step === null) {
                    RateLimiter::hit($userKey, $cfg['window']);
                    RateLimiter::hit($ipKey, $cfg['window']);
                    Audit::record($username, 'login.bad_totp', $ip);
                    throw new ApiException(401, 'INVALID_TOTP', 'Code de double authentification incorrect');
                }
                $user->forceFill(['totp_last_step' => $step])->save(); // un code ne sert qu'une fois
            }
        }
        RateLimiter::clear($userKey);
        if (Hash::needsRehash($user->password)) {
            $user->password = $password;
            $user->save();
        }
        Audit::record($username, $viaTrust ? 'login.ok_trusted' : 'login.ok', $ip);

        $family = bin2hex(random_bytes(16));
        $out = $this->issue($user, $family, ['ip' => $ip, 'user_agent' => $userAgent, 'started' => now()]);
        if ($viaTrust) {
            TrustedDevice::where('id', explode('.', (string) $trustToken, 2)[0])->update(['family_id' => $family]); // la confiance suit la session : la couper retire la confiance
        } elseif ($needsCode && $trust) {
            $secret = rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
            $td = TrustedDevice::create(['user_id' => $user->id, 'family_id' => $family, 'token_hash' => hash('sha256', $secret), 'expires_at' => now()->addDays(30)]);
            $out['trustToken'] = $td->id.'.'.$secret;
            Audit::record($username, 'device.trusted', $family);
        }

        return $out;
    }

    // ───────── Cuisine en ligne : nom + code PIN (comptes de « Équipe ») ─────────

    /** @return list<array{id:string,name:string}> */
    public function kitchenOperators(): array
    {
        return DB::table('staff')->where('role', 'kitchen')->where('active', true)->orderBy('display_name')->get()
            ->filter(fn ($r) => in_array('pwa', (array) json_decode($r->access, true), true))
            ->map(fn ($r) => ['id' => $r->id, 'name' => $r->display_name])->values()->all();
    }

    private function verifyStaffPin(string $pin, ?string $stored): bool
    {
        $parts = explode('$', (string) $stored);
        $ok = count($parts) === 3 && $parts[0] === 'pbkdf2' && ctype_xdigit($parts[1]) && strlen($parts[1]) % 2 === 0;
        $salt = $ok ? (string) hex2bin($parts[1]) : random_bytes(16);
        $calc = hash_pbkdf2('sha256', $pin, $salt, 210000, 64, false); // même coût que le compte existe ou non
        return $ok && hash_equals($parts[2], $calc);
    }

    /** Compte technique d'un cuisinier de « Équipe » : porte la session en ligne ; créé à la première connexion. */
    public function kitchenStaffUser(object $staff): User
    {
        $user = User::where('staff_id', $staff->id)->first();
        if ($user === null) {
            $user = User::create([
                'username' => 'cuisine-'.substr(sha1($staff->id), 0, 12),
                'display_name' => $staff->display_name,
                'role' => Role::Kitchen,
                'password' => bin2hex(random_bytes(24)), // jamais utilisé : la connexion se fait par PIN ou par lien
                'staff_id' => $staff->id,
            ]);
        }
        $user->forceFill(['display_name' => $staff->display_name, 'active' => true])->save();

        return $user;
    }

    /** Le compte de « Équipe » derrière une session de cuisine est-il toujours valable (actif, accès PWA) ? */
    public function staffUserValid(User $user): bool
    {
        if ($user->staff_id === null) {
            return true;
        }
        $row = DB::table('staff')->where('id', $user->staff_id)->first();

        return $row !== null && (bool) $row->active && $row->role === 'kitchen' && in_array('pwa', (array) json_decode($row->access, true), true);
    }

    /** @return array<string,mixed> */
    public function kitchenPinLogin(string $staffId, string $pin, string $ip, ?string $userAgent): array
    {
        $cfg = config('fastfood.login');
        $sKey = 'kpin:s:'.$staffId;
        $iKey = 'kpin:ip:'.$ip;
        if (RateLimiter::tooManyAttempts($sKey, $cfg['max_per_user']) || RateLimiter::tooManyAttempts($iKey, $cfg['max_per_ip'])) {
            throw new ApiException(429, 'TOO_MANY_ATTEMPTS', 'Trop de tentatives, réessayez plus tard', ['Retry-After' => (string) max(RateLimiter::availableIn($sKey), RateLimiter::availableIn($iKey))]);
        }
        $staff = DB::table('staff')->where('id', $staffId)->first();
        $eligible = $staff !== null && (bool) $staff->active && $staff->role === 'kitchen' && in_array('pwa', (array) json_decode($staff->access, true), true);
        $ok = $this->verifyStaffPin($pin, $staff?->pin_hash) && $eligible;
        if (! $ok) {
            RateLimiter::hit($sKey, $cfg['window']);
            RateLimiter::hit($iKey, $cfg['window']);
            Audit::record('kitchen-pin', 'login.failed', $staffId.' '.$ip);
            throw new ApiException(401, 'INVALID_CREDENTIALS', 'Code PIN incorrect');
        }
        RateLimiter::clear($sKey);
        $user = $this->kitchenStaffUser($staff);
        Audit::record($user->username, 'login.ok_kitchen_pin', $ip);

        return $this->issue($user, bin2hex(random_bytes(16)), ['ip' => $ip, 'user_agent' => $userAgent, 'started' => now()]);
    }

    /** Session de cuisine ouverte avec un lien généré par le gérant (sans identifiant ni mot de passe). */
    public function kitchenLogin(string $token, string $ip, ?string $userAgent): array
    {
        $key = 'kitchen-link:ip:'.$ip;
        if (RateLimiter::tooManyAttempts($key, 20)) {
            throw new ApiException(429, 'TOO_MANY_ATTEMPTS', 'Trop de tentatives, réessayez plus tard', ['Retry-After' => (string) RateLimiter::availableIn($key)]);
        }
        $parts = explode('.', $token, 2);
        $link = count($parts) === 2 ? \App\Models\KitchenLink::find($parts[0]) : null;
        $user = $link ? User::find($link->user_id) : null;
        if ($link === null || ! hash_equals($link->token_hash, hash('sha256', $parts[1])) || $link->revoked_at !== null || $user === null || ! $user->active || $user->role !== \App\Enums\Role::Kitchen || ! $this->staffUserValid($user)) {
            RateLimiter::hit($key, 300);
            Audit::record('kitchen-link', 'kitchen_link.refused', $ip);
            throw new ApiException(401, 'INVALID_LINK', "Ce lien n'est plus valable : demandez-en un nouveau au gérant");
        }
        $link->forceFill(['last_used_at' => now()])->save();
        $family = bin2hex(random_bytes(16));
        $out = $this->issue($user, $family, ['ip' => $ip, 'user_agent' => $userAgent, 'started' => now()]);
        RefreshToken::where('family_id', $family)->update(['kitchen_link_id' => $link->id]);
        Audit::record($user->username, 'login.ok_kitchen_link', $link->id);

        return $out;
    }

    private function findTrust(User $user, string $token): ?TrustedDevice
    {
        $parts = explode('.', $token, 2);
        $row = count($parts) === 2 ? TrustedDevice::find($parts[0]) : null;
        if ($row === null || $row->user_id !== $user->id || $row->revoked_at !== null || $row->expires_at->isPast() || ! hash_equals($row->token_hash, hash('sha256', $parts[1]))) {
            return null;
        }

        return $row;
    }

    public function untrust(string $family, string $actor): void
    {
        TrustedDevice::where('family_id', $family)->whereNull('revoked_at')->update(['revoked_at' => now()]);
        Audit::record($actor, 'device.untrust', $family);
    }

    private static function dummyHash(): string
    {
        return self::$dummyHash ??= Hash::make('mot-de-passe-factice-'.bin2hex(random_bytes(8)));
    }

    /** Pas TOTP accepté (±1 pas), strictement postérieur au dernier utilisé, ou null. */
    private function verifyTotp(User $user, string $code, int $lastStep): ?int
    {
        if (preg_match('/^\d{6}$/', $code) !== 1 || $user->totp_secret === null) {
            return null;
        }
        $step = $this->google2fa->verifyKeyNewer($user->totp_secret, $code, $lastStep, 1, intdiv(now()->getTimestamp(), 30));

        return $step === false ? null : (int) $step;
    }

    /** @return array<string,mixed> */
    /** @param array{ip?:?string,user_agent?:?string,started?:mixed} $meta */
    private function issue(User $user, string $family, array $meta = []): array
    {
        $ttl = (int) config('fastfood.access_ttl');
        $access = $user->createToken('access:'.$family, ['access'], now()->addSeconds($ttl))->plainTextToken;
        $secret = rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
        $rt = RefreshToken::create([
            'user_id' => $user->id,
            'family_id' => $family,
            'token_hash' => hash('sha256', $secret),
            'expires_at' => now()->addSeconds((int) config('fastfood.refresh_ttl')),
            'ip' => $meta['ip'] ?? null,
            'user_agent' => isset($meta['user_agent']) ? mb_substr((string) $meta['user_agent'], 0, 200) : null,
            'session_started_at' => $meta['started'] ?? now(),
        ]);

        return [
            'accessToken' => $access,
            'refreshToken' => $rt->id.'.'.$secret,
            'expiresIn' => $ttl,
            'user' => ['id' => $user->id, 'username' => $user->username, 'displayName' => $user->display_name, 'role' => $user->role->value],
        ];
    }

    /** @return array<string,mixed> */
    public function refresh(string $token, ?string $ip = null, ?string $userAgent = null): array
    {
        $parts = explode('.', $token, 2);
        $row = count($parts) === 2 ? RefreshToken::find($parts[0]) : null;
        if ($row === null || ! hash_equals($row->token_hash, hash('sha256', $parts[1]))) {
            throw new ApiException(401, 'INVALID_REFRESH', 'Session invalide');
        }
        if ($row->used_at !== null) {
            // Jeton déjà utilisé : probable vol. On coupe toute la famille de sessions.
            $this->revokeFamily($row->family_id, $row->user_id);
            Audit::record($row->user_id, 'refresh.reuse_detected', $row->family_id);
            throw new ApiException(401, 'REFRESH_REUSED', 'Session invalide, reconnectez-vous');
        }
        if ($row->revoked_at !== null && $row->revoke_reason === 'admin') {
            throw new ApiException(401, 'SESSION_REVOKED', "Vous avez été déconnecté par l'administrateur");
        }
        if ($row->revoked_at !== null || $row->expires_at->isPast()) {
            throw new ApiException(401, 'INVALID_REFRESH', 'Session expirée');
        }
        $user = User::find($row->user_id);
        if ($user === null || ! $user->active || ! $user->role->canUsePwa() || ! $this->staffUserValid($user)) {
            throw new ApiException(401, 'SESSION_REVOKED', "Ce compte a été désactivé par l'administrateur");
        }
        // Marquage atomique : deux renouvellements simultanés ne peuvent pas réussir tous les deux.
        if (RefreshToken::where('id', $row->id)->whereNull('used_at')->update(['used_at' => now()]) !== 1) {
            throw new ApiException(401, 'REFRESH_REUSED', 'Session invalide, reconnectez-vous');
        }
        $user->tokens()->where('name', 'access:'.$row->family_id)->delete(); // l'ancien jeton d'accès cesse de servir

        return $this->issue($user, $row->family_id, ['ip' => $ip ?? $row->ip, 'user_agent' => $userAgent ?? $row->user_agent, 'started' => $row->session_started_at]);
    }

    /** Changer son propre identifiant de connexion : le mot de passe est redemandé ; l'identifiant reste unique. Les sessions ouvertes continuent. */
    public function changeUsername(User $user, string $password, string $username, string $ip): string
    {
        $cfg = config('fastfood.login');
        $key = 'login:u:'.$user->username;
        if (RateLimiter::tooManyAttempts($key, $cfg['max_per_user'])) {
            throw new ApiException(429, 'TOO_MANY_ATTEMPTS', 'Trop de tentatives, réessayez plus tard', ['Retry-After' => (string) RateLimiter::availableIn($key)]);
        }
        if (! Hash::check($password, $user->password)) {
            RateLimiter::hit($key, $cfg['window']);
            Audit::record($user->username, 'username.change_failed', $ip);
            throw new ApiException(403, 'WRONG_PASSWORD', 'Mot de passe incorrect');
        }
        $username = mb_strtolower(trim($username));
        if (preg_match('/^[a-z0-9._-]{3,50}$/', $username) !== 1) {
            throw new ApiException(422, 'INVALID_USERNAME', 'Identifiant : 3 à 50 caractères (lettres, chiffres, . _ -)');
        }
        if ($username === $user->username) {
            throw new ApiException(422, 'SAME_USERNAME', 'C\'est déjà votre identifiant');
        }
        if (User::where('username', $username)->where('id', '!=', $user->id)->exists()) {
            throw new ApiException(409, 'USERNAME_TAKEN', 'Cet identifiant est déjà utilisé');
        }
        RateLimiter::clear($key);
        $old = $user->username;
        $user->username = $username;
        $user->save();
        Audit::record($username, 'username.changed', $old.' → '.$username);

        return $username;
    }

    /**
     * Changement de son propre mot de passe : l'actuel est exigé (et compté comme une tentative de connexion s'il est faux),
     * le nouveau suit la même règle qu'à la création. Les autres sessions de ce compte sont fermées ; celle en cours reste ouverte.
     */
    public function changePassword(User $user, string $current, string $new, ?string $keepFamily, string $ip): void
    {
        $cfg = config('fastfood.login');
        $key = 'login:u:'.$user->username;
        if (RateLimiter::tooManyAttempts($key, $cfg['max_per_user'])) {
            throw new ApiException(429, 'TOO_MANY_ATTEMPTS', 'Trop de tentatives, réessayez plus tard', ['Retry-After' => (string) RateLimiter::availableIn($key)]);
        }
        if (! Hash::check($current, $user->password)) {
            RateLimiter::hit($key, $cfg['window']);
            Audit::record($user->username, 'password.change_failed', $ip);
            throw new ApiException(403, 'WRONG_PASSWORD', 'Mot de passe actuel incorrect');
        }
        if (hash_equals($current, $new)) {
            throw new ApiException(422, 'SAME_PASSWORD', 'Le nouveau mot de passe doit être différent de l\'actuel');
        }
        $errors = PasswordPolicy::errors($new, $user->username);
        if ($errors !== []) {
            throw new ApiException(422, 'WEAK_PASSWORD', 'Mot de passe refusé : '.implode(', ', $errors));
        }
        RateLimiter::clear($key);
        $user->password = $new;
        $user->save();
        // les autres appareils connectés avec l'ancien mot de passe doivent se reconnecter
        $families = RefreshToken::where('user_id', $user->id)->whereNull('revoked_at')->when($keepFamily, fn ($q) => $q->where('family_id', '!=', $keepFamily))->distinct()->pluck('family_id');
        foreach ($families as $f) {
            $this->revokeFamily($f, $user->id);
        }
        TrustedDevice::where('user_id', $user->id)->when($keepFamily, fn ($q) => $q->where('family_id', '!=', $keepFamily))->delete();
        Audit::record($user->username, 'password.changed', $families->count().' autre(s) session(s) fermée(s)');
    }

    public function logout(string $token): void
    {
        $parts = explode('.', $token, 2);
        $row = count($parts) === 2 ? RefreshToken::find($parts[0]) : null;
        if ($row !== null) {
            $this->revokeFamily($row->family_id, $row->user_id);
        }
    }

    private function revokeFamily(string $family, string $userId): void
    {
        RefreshToken::where('family_id', $family)->whereNull('revoked_at')->update(['revoked_at' => now()]);
        User::find($userId)?->tokens()->where('name', 'access:'.$family)->delete();
    }

    // ───────── Double authentification ─────────

    /** @return array{secret:string,uri:string} */
    public function beginTotp(User $user): array
    {
        if ($user->totp_enabled) {
            throw new ApiException(409, 'TOTP_ALREADY_ENABLED', 'La double authentification est déjà active');
        }
        $secret = $this->google2fa->generateSecretKey(32);
        $user->forceFill(['totp_secret' => $secret, 'totp_last_step' => 0])->save();

        return ['secret' => $secret, 'uri' => $this->google2fa->getQRCodeUrl((string) config('fastfood.issuer'), $user->username, $secret)];
    }

    /**
     * Réaffiche la clé de double authentification déjà active (nouveau téléphone, application « Authenticator » réinstallée).
     * Le mot de passe est redemandé ; la clé ne change pas : l'ancien téléphone continue de fonctionner.
     *
     * @return array{secret:string,uri:string}
     */
    public function showTotp(User $user, string $password, string $ip): array
    {
        $cfg = config('fastfood.login');
        $key = 'login:u:'.$user->username;
        if (RateLimiter::tooManyAttempts($key, $cfg['max_per_user'])) {
            throw new ApiException(429, 'TOO_MANY_ATTEMPTS', 'Trop de tentatives, réessayez plus tard', ['Retry-After' => (string) RateLimiter::availableIn($key)]);
        }
        if (! Hash::check($password, $user->password)) {
            RateLimiter::hit($key, $cfg['window']);
            Audit::record($user->username, 'totp.show_failed', $ip);
            throw new ApiException(403, 'WRONG_PASSWORD', 'Mot de passe incorrect');
        }
        if (! $user->totp_enabled || $user->totp_secret === null) {
            throw new ApiException(409, 'TOTP_NOT_ENABLED', 'La double authentification n\'est pas encore activée sur ce compte');
        }
        RateLimiter::clear($key);
        Audit::record($user->username, 'totp.shown', $ip);

        return ['secret' => $user->totp_secret, 'uri' => $this->google2fa->getQRCodeUrl((string) config('fastfood.issuer'), $user->username, $user->totp_secret)];
    }

    private function checkPassword(User $user, string $password, string $ip, string $what): void
    {
        $cfg = config('fastfood.login');
        $key = 'login:u:'.$user->username;
        if (RateLimiter::tooManyAttempts($key, $cfg['max_per_user'])) {
            throw new ApiException(429, 'TOO_MANY_ATTEMPTS', 'Trop de tentatives, réessayez plus tard', ['Retry-After' => (string) RateLimiter::availableIn($key)]);
        }
        if (! Hash::check($password, $user->password)) {
            RateLimiter::hit($key, $cfg['window']);
            Audit::record($user->username, $what.'_failed', $ip);
            throw new ApiException(403, 'WRONG_PASSWORD', 'Mot de passe incorrect');
        }
        RateLimiter::clear($key);
    }

    /**
     * Nouvelle clé de double authentification (changement de propriétaire, téléphone perdu) : mot de passe redemandé,
     * l'ancienne clé ne marche plus, les autres sessions et appareils de confiance sont fermés.
     * Renvoie la nouvelle clé à scanner, à confirmer avec un code (/auth/totp/confirm).
     *
     * @return array{secret:string,uri:string}
     */
    public function renewTotp(User $user, string $password, ?string $keepFamily, string $ip): array
    {
        $this->checkPassword($user, $password, $ip, 'totp.renew');
        $user->forceFill(['totp_secret' => null, 'totp_enabled' => false, 'totp_last_step' => 0])->save();
        $this->closeOtherSessions($user, $keepFamily);
        Audit::record($user->username, 'totp.renewed', $ip);

        return $this->beginTotp($user);
    }

    /** Désactiver la double authentification de son compte : mot de passe et code actuel demandés. */
    public function disableTotp(User $user, string $password, string $code, string $ip): void
    {
        $this->checkPassword($user, $password, $ip, 'totp.disable');
        if (! $user->totp_enabled || $user->totp_secret === null) {
            throw new ApiException(409, 'TOTP_NOT_ENABLED', 'La double authentification n\'est pas activée');
        }
        if ($this->verifyTotp($user, $code, 0) === null) {
            Audit::record($user->username, 'totp.disable_failed', $ip);
            throw new ApiException(401, 'INVALID_TOTP', 'Code incorrect');
        }
        $user->forceFill(['totp_secret' => null, 'totp_enabled' => false, 'totp_last_step' => 0])->save();
        TrustedDevice::where('user_id', $user->id)->delete();
        Audit::record($user->username, 'totp.disabled', $ip);
    }

    private function closeOtherSessions(User $user, ?string $keepFamily): void
    {
        $families = RefreshToken::where('user_id', $user->id)->whereNull('revoked_at')->when($keepFamily, fn ($q) => $q->where('family_id', '!=', $keepFamily))->distinct()->pluck('family_id');
        foreach ($families as $f) {
            $this->revokeFamily($f, $user->id);
        }
        TrustedDevice::where('user_id', $user->id)->delete();
    }

    public function confirmTotp(User $user, string $code): void
    {
        if ($user->totp_secret === null || $user->totp_enabled) {
            throw new ApiException(409, 'TOTP_NOT_PENDING', 'Aucune activation en cours');
        }
        $step = $this->verifyTotp($user, $code, 0);
        if ($step === null) {
            throw new ApiException(401, 'INVALID_TOTP', 'Code incorrect');
        }
        $user->forceFill(['totp_enabled' => true, 'totp_last_step' => $step])->save();
        $user->tokens()->where('name', 'totp-setup')->delete(); // le jeton d'activation ne sert qu'une fois
        Audit::record($user->username, 'totp.enabled');
    }
}
