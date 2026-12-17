<?php

namespace App\Clients;

use App\Exceptions\ServiceUnavailableException;
use Exception;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\RequestException;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Throwable;

class ProductClient
{
    private const RETRYABLE = [408, 429, 502, 503, 504];

    protected string $baseUrl;

    public function __construct()
    {
        $this->baseUrl = config('services.product.url', env('PRODUCT_SERVICE_URL', 'http://product-services:3000'));
    }

    public function getProduct(int $productId): ?array
    {
        try {
            $requestId = request()?->attributes->get('request_id');
            $http = Http::baseUrl($this->baseUrl)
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

            if ($response->status() === 404) {
                return null;
            }

            if ($response->successful()) {
                $json = $response->json();
                return $json['data'] ?? $json;
            }

            Log::error("Product service mengembalikan status {$response->status()}: " . $response->body());
            throw new ServiceUnavailableException('Product service');
        } catch (ServiceUnavailableException $e) {
            throw $e;
        } catch (ConnectionException $e) {
            Log::error('Product service timeout/koneksi gagal: ' . $e->getMessage(), [
                'product_id' => $productId,
                'url' => "{$this->baseUrl}/products/{$productId}",
            ]);
            throw new ServiceUnavailableException('Product service');
        } catch (Throwable $e) {
            Log::error('Gagal menghubungi product-service: ' . $e->getMessage(), [
                'product_id' => $productId,
                'url' => "{$this->baseUrl}/products/{$productId}",
            ]);
            throw new ServiceUnavailableException('Product service');
        }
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
