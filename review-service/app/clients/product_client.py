import os
import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry
from app.exceptions import ProductServiceUnavailableError
from app.observability import propagation_headers

# Satu sesi dipakai bersama, supaya koneksi bisa dipakai ulang.
# total=1 berarti satu pengulangan, jadi paling banyak dua percobaan.
retry_strategy = Retry(
    total=1,
    backoff_factor=0.1,
    backoff_jitter=0.1,
    status_forcelist=[408, 429, 502, 503, 504],
    allowed_methods=["GET"],
    respect_retry_after_header=True,
    raise_on_status=False,
)

session = requests.Session()
session.mount("http://", HTTPAdapter(max_retries=retry_strategy))
session.mount("https://", HTTPAdapter(max_retries=retry_strategy))

TIMEOUT_SECONDS = 1


def product_exists(product_id):
    base_url = os.getenv("PRODUCT_SERVICE_URL", "http://localhost:3000")
    try:
        response = session.get(
            f"{base_url}/products/{product_id}",
            headers=propagation_headers(),
            timeout=TIMEOUT_SECONDS,
        )
    except requests.RequestException as error:
        raise ProductServiceUnavailableError("Product service tidak dapat dihubungi", cause=error) from error

    if response.status_code == 200:
        return True
    if response.status_code == 404:
        return False
    raise ProductServiceUnavailableError(f"Product service membalas error {response.status_code}")
