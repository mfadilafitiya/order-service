<?php

namespace App\Services;

use App\Exceptions\ProductServiceUnavailable;
use Exception;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\RequestException;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Throwable;

class ProductService
{
    private const RETRYABLE = [408, 429, 502, 503, 504];

    public function getProduct(int $productId): ?array
    {
        try {
            $requestId = request()?->attributes->get('request_id');
            $http = Http::baseUrl(config('services.produk.url'))
                ->timeout(1)
                ->retry(
                    2,
                    fn (int $attempt, Exception $exception) => random_int(0, $attempt * 100),
                    fn (Throwable $exception) => $this->shouldRetry($exception),
                    throw: false,
                );
            if ($requestId) {
                $http = $http->withHeaders(['X-Request-Id' => $requestId]);
            }
            $response = $http->get("/products/{$productId}");
        } catch (ConnectionException $exception) {
            Log::error('Gagal menghubungi product-service', [
                'product_id' => $productId,
                'error' => $exception->getMessage(),
            ]);
            throw new ProductServiceUnavailable('product-service tidak menjawab', 0, $exception);
        }

        if ($response->successful() && isset($response->json()['data'])) {
            return $response->json()['data'];
        }

        if ($response->status() === 404) {
            return null;
        }

        throw new ProductServiceUnavailable("product-service menjawab {$response->status()}");
    }

    private function shouldRetry(Throwable $exception): bool
    {
        if ($exception instanceof ConnectionException) {
            return true;
        }

        return $exception instanceof RequestException
            && in_array($exception->response->status(), self::RETRYABLE, true);
    }
}
