<?php

namespace App\Models;

use App\Models\Concerns\HasHexId;
use Illuminate\Database\Eloquent\Model;

class Device extends Model
{
    use HasHexId;

    protected $guarded = [];

    protected $hidden = ['key_hash'];

    protected function casts(): array
    {
        return ['revoked_at' => 'datetime', 'last_seen_at' => 'datetime', 'first_sync_at' => 'datetime'];
    }
}
