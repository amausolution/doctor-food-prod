<?php

namespace App\Http\Controllers;

use App\Services\PairingService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class DeviceController extends Controller
{
    public function __construct(private readonly PairingService $pairing) {}

    public function pair(Request $request): JsonResponse
    {
        $b = $this->body($request);

        return response()->json(
            $this->pairing->pair($this->str($b, 'code'), isset($b['name']) && is_string($b['name']) ? $b['name'] : '', (string) $request->ip()),
            201,
        );
    }
}
