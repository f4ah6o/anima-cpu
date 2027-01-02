"""A small HTTP/1.1 server on asyncio: keep-alive, sendfile, ranges, event streams. Nothing the WebUI does not use."""
from __future__ import annotations

import asyncio
import gzip
import hashlib
import hmac
import json
import mimetypes
import os
import re
import sys
import traceback
from email.utils import formatdate
from http import HTTPStatus
from pathlib import Path
from urllib.parse import parse_qsl, quote, unquote, urlsplit

HEAD_LIMIT = 32 << 10
JSON_LIMIT = 4 << 20
_TEXT = ("text/", "application/json", "application/javascript", "application/manifest+json", "image/svg+xml")
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("image/webp", ".webp")
mimetypes.add_type("application/manifest+json", ".webmanifest")


class HTTPError(Exception):
    def __init__(self, status: int, message: str = ""):
        super().__init__(message or HTTPStatus(status).phrase)
        self.status = status


class Request:
    __slots__ = ("method", "path", "query", "headers", "reader", "length", "local", "args")

    def __init__(self, method, path, query, headers, reader, local):
        self.method, self.path, self.query, self.headers = method, path, query, headers
        self.reader, self.local, self.args = reader, local, ()
        try:
            self.length = max(0, int(headers.get("content-length", 0)))
        except ValueError:
            raise HTTPError(400) from None

    async def body(self, limit=JSON_LIMIT) -> bytes:
        if self.length > limit:
            raise HTTPError(413, "too large")
        data = await self.reader.readexactly(self.length) if self.length else b""
        self.length = 0
        return data

    async def json(self) -> dict:
        try:
            value = json.loads(await self.body() or b"{}")
        except ValueError:
            raise HTTPError(400, "expected JSON") from None
        if not isinstance(value, dict):
            raise HTTPError(400, "expected a JSON object")
        return value

    async def save(self, path: Path, limit: int) -> None:
        """Stream the body to a file; big uploads are never held in memory."""
        if not self.length or self.length > limit:
            raise HTTPError(413 if self.length else 400, "too large" if self.length else "empty upload")
        try:
            with open(path, "xb") as f:
                while self.length:
                    chunk = await self.reader.read(min(self.length, 1 << 20))
                    if not chunk:
                        raise ConnectionResetError
                    f.write(chunk)
                    self.length -= len(chunk)
        except BaseException:
            path.unlink(missing_ok=True)
            raise


class Response:
    __slots__ = ("status", "headers", "body", "file", "stream")

    def __init__(self, body=b"", status=200, headers=None, file=None, stream=None):
        self.status, self.headers, self.body, self.file, self.stream = status, headers or {}, body, file, stream


def reply(value, status=200, **headers) -> Response:
    body = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()
    return Response(body, status, {"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
                                   **{k.replace("_", "-"): v for k, v in headers.items()}})


def file_reply(path, cache="private, max-age=31536000, immutable", name=None, mime=None) -> Response:
    headers = {"Content-Type": mime or mimetypes.guess_type(str(path))[0] or "application/octet-stream",
               "Cache-Control": cache}
    if name:
        headers["Content-Disposition"] = f"attachment; filename*=UTF-8''{quote(name)}"
    return Response(file=path, headers=headers)


class EventStream:
    """One browser listening. A slow one loses its connection rather than filling the memory."""

    def __init__(self, writer):
        self.writer, self.monitor = writer, False
        self.closed = asyncio.Event()

    def send(self, event: str, data) -> None:
        if self.closed.is_set():
            return
        try:
            text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
            self.writer.write(f"event: {event}\ndata: {text}\n\n".encode())
            if self.writer.transport.is_closing() or self.writer.transport.get_write_buffer_size() > 4 << 20:
                self.closed.set()
        except (OSError, RuntimeError):
            self.closed.set()


class Server:
    def __init__(self, static: Path, token: str | None = None):
        self.token = token
        self.routes: list[tuple[str, re.Pattern, object]] = []
        self.static = static
        self._assets: dict[str, tuple[int, bytes, bytes | None, str, str]] = {}
        self.hosts = {"localhost", "127.0.0.1", "[::1]"}

    def route(self, method: str, pattern: str):
        def add(fn):
            self.routes.append((method, re.compile(pattern), fn))
            return fn
        return add

    async def listen(self, host: str, port: int):
        return await asyncio.start_server(self._client, host, port, limit=1 << 20, backlog=128)

    # --- one connection ---
    async def _client(self, reader, writer):
        peer = writer.get_extra_info("peername")
        local = bool(peer) and peer[0] in ("127.0.0.1", "::1")
        try:
            while True:
                try:
                    head = await reader.readuntil(b"\r\n\r\n")
                except asyncio.LimitOverrunError:
                    break
                if len(head) > HEAD_LIMIT:
                    break
                keep = await self._one(head, reader, writer, local)
                await writer.drain()
                if not keep:
                    break
        except (asyncio.IncompleteReadError, ConnectionError, TimeoutError):
            pass
        except asyncio.CancelledError:
            raise
        except Exception:
            traceback.print_exc()
        finally:
            writer.close()

    async def _one(self, head: bytes, reader, writer, local: bool) -> bool:
        lines = head.decode("latin-1").split("\r\n")
        try:
            method, target, proto = lines[0].split(" ")
            headers = {}
            for line in lines[1:]:
                if line:
                    k, v = line.split(":", 1)
                    headers[k.strip().lower()] = v.strip()
            url = urlsplit(target)
            req = Request(method, unquote(url.path), dict(parse_qsl(url.query)), headers, reader, local)
        except (ValueError, HTTPError):
            writer.write(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            return False
        if "chunked" in headers.get("transfer-encoding", ""):
            writer.write(b"HTTP/1.1 411 Length Required\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            return False
        keep = proto == "HTTP/1.1" and headers.get("connection", "").lower() != "close"
        try:
            res = self._guard(req) or await self._dispatch(req)
        except HTTPError as e:
            res = reply({"error": str(e)}, e.status)
        except (ConnectionError, asyncio.IncompleteReadError):
            raise
        except Exception as e:
            traceback.print_exc()
            res = reply({"error": f"{type(e).__name__}: {e}"}, 500)
        if req.length:  # an unread body: what follows on this connection is not a request
            keep = False
        await self._send(req, res, writer, keep)
        return keep and res.stream is None

    def _guard(self, req: Request) -> Response | None:
        """Keep other web pages, and other machines without the token, away from an API that runs and deletes things."""
        host = req.headers.get("host", "").rsplit(":", 1)[0] if not req.headers.get("host", "").endswith("]") \
            else req.headers.get("host", "")
        if self.token:
            given = req.query.get("token") or dict(
                p.strip().split("=", 1) for p in req.headers.get("cookie", "").split(";") if "=" in p).get("anima", "")
            if not hmac.compare_digest(given.encode(), self.token.encode()) and not (req.local and host in self.hosts):
                return Response("この画面を開くには、起動時に表示された URL を使ってください。\n"
                                "Open the URL that was printed when the server started.\n".encode(),
                                403, {"Content-Type": "text/plain; charset=utf-8"})
            if req.query.get("token") and req.path == "/":
                return Response(status=303, headers={
                    "Location": "/", "Set-Cookie": f"anima={self.token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000"})
        elif host not in self.hosts:
            raise HTTPError(403, "unknown host name")
        if req.method not in ("GET", "HEAD"):
            origin = req.headers.get("origin")
            if req.headers.get("x-anima") != "1" or (origin and urlsplit(origin).netloc != req.headers.get("host")):
                raise HTTPError(403, "cross-site request refused")
        return None

    async def _dispatch(self, req: Request) -> Response:
        method = "GET" if req.method == "HEAD" else req.method
        found = False
        for m, pattern, fn in self.routes:
            match = pattern.fullmatch(req.path)
            if match:
                found = True
                if m == method:
                    req.args = match.groups()
                    return await fn(req)
        if found:
            raise HTTPError(405)
        if method != "GET":
            raise HTTPError(404)
        return self._asset(req)

    def _asset(self, req: Request) -> Response:
        """A file of the page itself: kept in memory, compressed once, checked for changes by its date."""
        rel = "index.html" if req.path == "/" else req.path.lstrip("/")
        path = (self.static / rel).resolve()
        if not path.is_file() or self.static.resolve() not in path.parents:
            raise HTTPError(404)
        mtime = path.stat().st_mtime_ns
        entry = self._assets.get(rel)
        if not entry or entry[0] != mtime:
            raw = path.read_bytes()
            mime = mimetypes.guess_type(rel)[0] or "application/octet-stream"
            text = mime.startswith(_TEXT)
            entry = (mtime, raw, gzip.compress(raw, 9) if text and len(raw) > 600 else None,
                     f'"{hashlib.blake2b(raw, digest_size=8).hexdigest()}"', mime + ("; charset=utf-8" if text else ""))
            self._assets[rel] = entry
        _, raw, packed, etag, mime = entry
        headers = {"Content-Type": mime, "ETag": etag, "Cache-Control": "no-cache"}
        if rel == "index.html":
            headers["Content-Security-Policy"] = ("default-src 'self'; img-src 'self' blob: data:; style-src 'self' "
                                                  "'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'")
        if req.headers.get("if-none-match") == etag:
            return Response(status=304, headers=headers)
        if packed and "gzip" in req.headers.get("accept-encoding", ""):
            return Response(packed, headers={**headers, "Content-Encoding": "gzip", "Vary": "Accept-Encoding"})
        return Response(raw, headers=headers)

    # --- answers ---
    @staticmethod
    def _head(status: int, headers: dict) -> bytes:
        lines = [f"HTTP/1.1 {status} {HTTPStatus(status).phrase}", *(f"{k}: {v}" for k, v in headers.items())]
        return ("\r\n".join(lines) + "\r\n\r\n").encode("latin-1")

    async def _send(self, req: Request, res: Response, writer, keep: bool) -> None:
        headers = {"X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
                   "Cross-Origin-Resource-Policy": "same-origin", **res.headers,
                   "Connection": "keep-alive" if keep else "close"}
        if res.stream:
            headers["Connection"] = "close"
            writer.write(self._head(res.status, headers))
            await res.stream(req.reader, writer)
            return
        if res.file is not None:
            await self._send_file(req, res, writer, headers)
            return
        if res.status not in (204, 304):
            headers["Content-Length"] = str(len(res.body))
        writer.write(self._head(res.status, headers))
        if req.method != "HEAD" and res.status != 304:
            writer.write(res.body)

    async def _send_file(self, req, res, writer, headers) -> None:
        try:
            f = open(res.file, "rb")
        except OSError:
            body = b'{"error":"file not found"}'
            writer.write(self._head(404, {"Content-Type": "application/json", "Content-Length": str(len(body)),
                                          "Cache-Control": "no-store", "Connection": headers["Connection"]}) + body)
            return
        with f:
            st = os.fstat(f.fileno())
            start, end, status = 0, st.st_size, 200
            m = re.fullmatch(r"bytes=(\d*)-(\d*)", req.headers.get("range", ""))
            if m and (m.group(1) or m.group(2)):
                start = int(m.group(1)) if m.group(1) else max(0, st.st_size - int(m.group(2)))
                end = min(st.st_size, int(m.group(2)) + 1) if m.group(1) and m.group(2) else st.st_size
                if start < end:
                    status = 206
                    headers["Content-Range"] = f"bytes {start}-{end - 1}/{st.st_size}"
                else:
                    start, end = 0, st.st_size
            headers.update({"Content-Length": str(end - start), "Accept-Ranges": "bytes",
                            "Last-Modified": formatdate(st.st_mtime, usegmt=True)})
            writer.write(self._head(status, headers))
            if req.method == "HEAD" or end == start:
                return
            await writer.drain()
            await asyncio.get_running_loop().sendfile(writer.transport, f, start, end - start)


def event_stream(on_open) -> Response:
    """An endless answer: on_open(stream) registers it and returns a function that takes it off again."""
    async def run(reader, writer):
        stream = EventStream(writer)
        off = on_open(stream)
        gone = asyncio.ensure_future(reader.read(1))  # ends when the browser goes away, so its work stops at once
        gone.add_done_callback(lambda task: (task.cancelled() or task.exception(), stream.closed.set()))
        try:
            while not stream.closed.is_set():
                try:
                    await asyncio.wait_for(stream.closed.wait(), 20)
                except asyncio.TimeoutError:
                    writer.write(b": \n\n")
                    await asyncio.wait_for(writer.drain(), 20)
        except (ConnectionError, asyncio.TimeoutError):
            pass
        finally:
            gone.cancel()
            stream.closed.set()
            off()
    return Response(stream=run, headers={"Content-Type": "text/event-stream; charset=utf-8",
                                         "Cache-Control": "no-store", "X-Accel-Buffering": "no"})


def log(message: str) -> None:
    print(message, file=sys.stderr, flush=True)
