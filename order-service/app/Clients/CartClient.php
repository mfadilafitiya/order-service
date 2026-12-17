<?php

namespace App\Clients;

use App\Exceptions\ServiceUnavailableException;
use Exception;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\RequestException;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Throwable;

class CartClient
{
    private const RETRYABLE = [408, 429, 502, 503, 504];

    protected string $baseUrl;

    public function __construct()
    {
        $this->baseUrl = config('services.cart.url', env('CART_SERVICE_URL', 'http://cart-service:3002'));
    }

    public function getCart(int $userId): array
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
            $response = $http->get("/carts/{$userId}");

            if ($response->successful()) {
                return $response->json('data') ?? [];
            }

            Log::error("Cart service mengembalikan status {$response->status()}: " . $response->body());
            throw new ServiceUnavailableException('Cart service');
        } catch (ServiceUnavailableException $e) {
            throw $e;
        } catch (ConnectionException $e) {
            Log::error('Cart service timeout/koneksi gagal: ' . $e->getMessage(), [
                'user_id' => $userId,
                'url' => "{$this->baseUrl}/carts/{$userId}",
            ]);
            throw new ServiceUnavailableException('Cart service');
        } catch (Throwable $e) {
            Log::error('Gagal menghubungi cart-service: ' . $e->getMessage(), [
                'user_id' => $userId,
                'url' => "{$this->baseUrl}/carts/{$userId}",
            ]);
            throw new ServiceUnavailableException('Cart service');
        }
    }

    public function clearCart(int $userId): bool
    {
        try {
            $requestId = request()?->attributes->get('request_id');
            $http = Http::timeout(1);
            if ($requestId) {
                $http = $http->withHeaders(['X-Request-Id' => $requestId]);
            }
            $response = $http->delete("{$this->baseUrl}/carts/{$userId}");
            return $response->successful();
        } catch (Throwable $e) {
            Log::warning("Gagal memanggil endpoint clear cart untuk user {$userId}: " . $e->getMessage());
            return false;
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
