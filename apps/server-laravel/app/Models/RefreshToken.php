<?php

namespace App\Models;

use App\Models\Concerns\HasHexId;
use Illuminate\Database\Eloquent\Model;

class RefreshToken extends Model
{
    use HasHexId;

    protected $guarded = [];

    protected function casts(): array
    {
        return ['expires_at' => 'datetime', 'used_at' => 'datetime', 'revoked_at' => 'datetime', 'session_started_at' => 'datetime'];
    }
}
