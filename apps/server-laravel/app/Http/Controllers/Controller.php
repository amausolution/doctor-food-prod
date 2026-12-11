<?php

namespace App\Http\Controllers;

use App\Support\ApiException;
use Illuminate\Http\Request;

abstract class Controller
{
    /** @return array<string,mixed> corps JSON (objet) */
    protected function body(Request $request): array
    {
        $raw = $request->getContent();
        if ($raw === '') {
            return [];
        }
        $b = json_decode($raw, true);
        // Un JSON mal formé, ou une liste/un scalaire au lieu d'un objet, est refusé explicitement.
        if (! is_array($b) || ($b !== [] && array_is_list($b))) {
            throw new ApiException(400, 'INVALID_JSON', 'Corps JSON (objet) attendu');
        }

        return $b;
    }

    /** @param array<string,mixed> $b */
    protected function str(array $b, string $key): string
    {
        $v = $b[$key] ?? null;
        if (! is_string($v) || $v === '' || strlen($v) > 1000) {
            throw new ApiException(400, 'INVALID_BODY', "Champ « $key » requis");
        }

        return $v;
    }
}
