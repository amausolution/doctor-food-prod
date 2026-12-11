<?php

namespace App\Models\Concerns;

/** Identifiant de 32 caractères hexadécimaux (128 bits aléatoires), généré à la création. */
trait HasHexId
{
    public static function bootHasHexId(): void
    {
        static::creating(function ($model): void {
            if (empty($model->{$model->getKeyName()})) {
                $model->{$model->getKeyName()} = bin2hex(random_bytes(16));
            }
        });
    }

    public function getIncrementing(): bool
    {
        return false;
    }

    public function getKeyType(): string
    {
        return 'string';
    }
}
