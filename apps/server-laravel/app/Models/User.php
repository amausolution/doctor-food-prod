<?php

namespace App\Models;

use App\Enums\Role;
use App\Models\Concerns\HasHexId;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Foundation\Auth\User as Authenticatable;
use Illuminate\Notifications\Notifiable;
use Laravel\Sanctum\HasApiTokens;

/**
 * @property string $id
 * @property string $username
 * @property string $display_name
 * @property Role $role
 * @property string|null $totp_secret
 * @property bool $totp_enabled
 * @property int $totp_last_step
 * @property bool $active
 */
class User extends Authenticatable
{
    use HasApiTokens, HasHexId, Notifiable;

    protected $guarded = [];

    protected $hidden = ['password', 'totp_secret'];

    protected function casts(): array
    {
        return [
            'role' => Role::class,
            'password' => 'hashed',
            // Le secret 2FA est chiffré en base avec APP_KEY.
            'totp_secret' => 'encrypted',
            'totp_enabled' => 'boolean',
            'totp_last_step' => 'integer',
            'active' => 'boolean',
        ];
    }
}
