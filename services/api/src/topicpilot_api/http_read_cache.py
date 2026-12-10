"""Small process-local ETag cache for public EOD read endpoints."""

from __future__ import annotations

import hashlib
import time
from dataclasses import dataclass
from threading import Lock
from typing import Any

# Home has same-session revisions written by a separate Worker process. A
# process-local TTL cannot observe those commits and would mask corrected cards.
_CACHEABLE_PATHS = frozenset({"/api/v2/topics", "/api/v2/topic-catalog"})
_CACHE_CONTROL = "public, max-age=60, stale-while-revalidate=300"


@dataclass(frozen=True)
class _CachedResponse:
    expires_at: float
    status: int
    headers: list[tuple[bytes, bytes]]
    body: bytes
    etag: bytes


def _header(headers: list[tuple[bytes, bytes]], name: bytes) -> bytes | None:
    name = name.lower()
    return next((value for key, value in headers if key.lower() == name), None)


def _matches_etag(request_value: bytes | None, etag: bytes) -> bool:
    if not request_value:
        return False
    target = etag.decode("ascii")
    for candidate in request_value.decode("latin-1").split(","):
        normalized = candidate.strip()
        if normalized == "*":
            return True
        if normalized.startswith("W/"):
            normalized = normalized[2:]
        if normalized == target:
            return True
    return False


class ETagReadCacheMiddleware:
    """Cache successful JSON GET responses and honor conditional requests."""

    def __init__(self, app: Any, *, ttl_seconds: int = 60) -> None:
        self.app = app
        self.ttl_seconds = ttl_seconds
        self._cache: dict[tuple[bytes, bytes, bool, bytes], _CachedResponse] = {}
        self._lock = Lock()

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] != "http" or scope.get("method") != "GET":
            await self.app(scope, receive, send)
            return
        path = scope.get("path", "")
        if path not in _CACHEABLE_PATHS:
            await self.app(scope, receive, send)
            return

        request_headers = list(scope.get("headers", []))
        headers = {key.lower(): value for key, value in request_headers}
        if b"authorization" in headers or b"cookie" in headers:
            await self.app(scope, receive, send)
            return
        accept_encoding = headers.get(b"accept-encoding", b"").lower()
        gzip_accepted = False
        for token in accept_encoding.split(b","):
            encoding, *parameters = token.strip().split(b";")
            if encoding.strip() != b"gzip":
                continue
            quality = 1.0
            for parameter in parameters:
                key, _, value = parameter.strip().partition(b"=")
                if key.lower() == b"q":
                    try:
                        quality = float(value)
                    except ValueError:
                        quality = 0.0
            gzip_accepted = quality > 0
            break
        query = scope.get("query_string", b"")
        origin = headers.get(b"origin", b"")
        cache_key = (path.encode("utf-8"), query, gzip_accepted, origin)
        request_cache_control = headers.get(b"cache-control", b"").lower()
        bypass_cache = b"no-cache" in request_cache_control or b"no-store" in request_cache_control
        do_not_store = b"no-store" in request_cache_control
        now = time.monotonic()

        with self._lock:
            entry = self._cache.get(cache_key)
            if entry is not None and entry.expires_at <= now:
                self._cache.pop(cache_key, None)
                entry = None
        if entry is not None and not bypass_cache:
            await self._send_cached(entry, headers.get(b"if-none-match"), send)
            return

        captured: list[dict[str, Any]] = []

        async def capture(message: dict[str, Any]) -> None:
            captured.append(message)

        await self.app(scope, receive, capture)
        starts = [item for item in captured if item["type"] == "http.response.start"]
        if not starts:
            for message in captured:
                await send(message)
            return
        start = starts[0]
        response_headers = list(start.get("headers", []))
        body = b"".join(
            item.get("body", b"") for item in captured if item["type"] == "http.response.body"
        )
        content_type = _header(response_headers, b"content-type") or b""
        status = start["status"]
        is_json = b"application/json" in content_type or b"application/problem+json" in content_type
        if status == 200 and is_json and not do_not_store:
            etag = b'"' + hashlib.sha256(body).hexdigest().encode("ascii") + b'"'
            response_headers = [
                (key, value)
                for key, value in response_headers
                if key.lower() not in {b"etag", b"cache-control"}
            ]
            response_headers.extend(
                [
                    (b"etag", etag),
                    (b"cache-control", _CACHE_CONTROL.encode("ascii")),
                ]
            )
            vary = _header(response_headers, b"vary") or b""
            vary_tokens = [token.strip() for token in vary.split(b",") if token.strip()]
            if not any(token.lower() == b"accept-encoding" for token in vary_tokens):
                vary_tokens.append(b"Accept-Encoding")
            response_headers = [
                (key, value) for key, value in response_headers if key.lower() != b"vary"
            ]
            response_headers.append((b"vary", b", ".join(vary_tokens)))
            entry = _CachedResponse(
                expires_at=time.monotonic() + self.ttl_seconds,
                status=status,
                headers=response_headers,
                body=body,
                etag=etag,
            )
            with self._lock:
                for expired_key in [
                    key
                    for key, cached in self._cache.items()
                    if cached.expires_at <= time.monotonic()
                ]:
                    self._cache.pop(expired_key, None)
                while len(self._cache) >= 16:
                    self._cache.pop(next(iter(self._cache)))
                self._cache[cache_key] = entry
            if _matches_etag(headers.get(b"if-none-match"), etag):
                await self._send_not_modified(entry, send)
                return
            await send({**start, "headers": response_headers})
            # The inner gzip middleware has already finalized this JSON body.
            await send({"type": "http.response.body", "body": body})
            return

        for message in captured:
            await send(message)

    async def _send_cached(
        self, entry: _CachedResponse, request_etag: bytes | None, send: Any
    ) -> None:
        if _matches_etag(request_etag, entry.etag):
            await self._send_not_modified(entry, send)
            return
        await send(
            {"type": "http.response.start", "status": entry.status, "headers": entry.headers}
        )
        await send({"type": "http.response.body", "body": entry.body})

    async def _send_not_modified(self, entry: _CachedResponse, send: Any) -> None:
        retained = [
            (key, value)
            for key, value in entry.headers
            if key.lower() in {b"etag", b"cache-control", b"vary"}
        ]
        await send({"type": "http.response.start", "status": 304, "headers": retained})
        await send({"type": "http.response.body", "body": b""})


__all__ = ["ETagReadCacheMiddleware"]
