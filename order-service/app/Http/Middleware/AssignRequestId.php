<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;
use Symfony\Component\HttpFoundation\Response;

class AssignRequestId
{
    private const VALID_ID = '/^[A-Za-z0-9._-]{8,64}$/';

    public function handle(Request $request, Closure $next): Response
    {
        $incoming = $request->header('X-Request-Id');
        $requestId = is_string($incoming) && preg_match(self::VALID_ID, $incoming) === 1
            ? $incoming
            : (string) Str::uuid();

        $request->attributes->set('request_id', $requestId);
        Log::shareContext([
            'service' => 'order-service',
            'requestId' => $requestId,
        ]);

        $start = hrtime(true);
        $response = $next($request);
        $ms = round((hrtime(true) - $start) / 1e6, 1);

        $response->headers->set('X-Request-Id', $requestId);

        if (!$request->is('health', 'up')) {
            $status = $response->getStatusCode();
            $level = $status >= 500 ? 'error' : ($status >= 400 ? 'warning' : 'info');
            Log::log($level, 'request', [
                'method' => $request->method(),
                'path' => '/' . ltrim($request->path(), '/'),
                'status' => $status,
                'ms' => $ms,
            ]);
        }

        return $response;
    }
}
