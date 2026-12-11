<?php

namespace App\Http\Middleware;

use App\Support\ApiException;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

class LimitBodySize
{
    public function handle(Request $request, Closure $next): Response
    {
        $max = (int) config($request->is('sync/backup') ? 'fastfood.max_backup_bytes' : 'fastfood.max_body_bytes');
        if ((int) $request->header('Content-Length', '0') > $max || strlen($request->getContent()) > $max) {
            throw new ApiException(413, 'BODY_TOO_LARGE', 'Requête trop volumineuse');
        }

        return $next($request);
    }
}
