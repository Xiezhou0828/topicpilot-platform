import gzip
import json
from time import perf_counter

from starlette.middleware.gzip import GZipMiddleware

from topicpilot_api.http_read_cache import ETagReadCacheMiddleware


def _run_immediate(coroutine):
    """Run this no-I/O ASGI fixture without opening a restricted loopback socket."""

    try:
        coroutine.send(None)
    except StopIteration as result:
        return result.value
    coroutine.close()
    raise AssertionError("ASGI fixture unexpectedly yielded while exercising the cache")


def test_public_read_cache_compresses_reuses_etag_and_honors_conditional_get():
    calls = 0

    async def endpoint(scope, receive, send):
        nonlocal calls
        calls += 1
        body = json.dumps({"requestNumber": calls, "payload": "x" * 2400}).encode()
        await send(
            {
                "type": "http.response.start",
                "status": 200,
                "headers": [(b"content-type", b"application/json")],
            }
        )
        await send({"type": "http.response.body", "body": body})

    app = ETagReadCacheMiddleware(GZipMiddleware(endpoint, minimum_size=1000), ttl_seconds=60)

    async def request(*, etag=None, cache_control=None):
        headers = [(b"accept-encoding", b"gzip")]
        if etag is not None:
            headers.append((b"if-none-match", etag))
        if cache_control is not None:
            headers.append((b"cache-control", cache_control))
        scope = {
            "type": "http",
            "method": "GET",
            "path": "/api/v2/topics",
            "query_string": b"view=summary",
            "headers": headers,
        }
        messages = []

        async def receive():
            return {"type": "http.request", "body": b"", "more_body": False}

        async def send(message):
            messages.append(message)

        await app(scope, receive, send)
        start = next(item for item in messages if item["type"] == "http.response.start")
        body = b"".join(
            item.get("body", b"") for item in messages if item["type"] == "http.response.body"
        )
        return start["status"], dict(start["headers"]), body

    started = perf_counter()
    cold = _run_immediate(request())
    cold_ms = (perf_counter() - started) * 1000
    started = perf_counter()
    hot = _run_immediate(request())
    hot_ms = (perf_counter() - started) * 1000
    conditional = _run_immediate(request(etag=hot[1][b"etag"]))
    refreshed = _run_immediate(request(cache_control=b"no-cache"))
    no_store = _run_immediate(request(cache_control=b"no-store"))

    assert cold[0] == hot[0] == 200
    assert cold[1][b"content-encoding"] == b"gzip"
    assert cold[1][b"etag"] == hot[1][b"etag"]
    assert cold[1][b"cache-control"] == b"public, max-age=60, stale-while-revalidate=300"
    assert json.loads(gzip.decompress(hot[2]))["requestNumber"] == 1
    assert conditional[0] == 304
    assert conditional[2] == b""
    assert json.loads(gzip.decompress(refreshed[2]))["requestNumber"] == 2
    assert json.loads(gzip.decompress(no_store[2]))["requestNumber"] == 3
    assert b"cache-control" not in no_store[1]
    assert calls == 3
    print(
        f"read cache fixture: cold={cold_ms:.3f}ms/{len(cold[2])}B, "
        f"hot={hot_ms:.3f}ms/{len(hot[2])}B gzip"
    )
