"""Filtering DNS server: the only resolver reachable during a session.

Blocked names answer NXDOMAIN. Allowed names are forwarded to the upstream
resolver captured before the session started, and the returned A/AAAA records
feed the firewall's destination allowlist, so the IP layer stays closed to
everything that was not resolved through here.
"""

from __future__ import annotations

import socket
import socketserver
import struct
import threading

NXDOMAIN = 3


def parse_qname(data: bytes) -> tuple[str, int]:
    if len(data) < 12:
        raise ValueError("short packet")
    offset = 12
    labels: list[str] = []
    while offset < len(data):
        length = data[offset]
        if length == 0:
            offset += 1
            break
        if length & 0xC0:
            raise ValueError("compression in question")
        labels.append(data[offset + 1 : offset + 1 + length].decode("latin-1"))
        offset += 1 + length
    return ".".join(labels).lower(), offset


def build_nxdomain(query: bytes) -> bytes:
    if len(query) < 12:
        return b""
    _, end = parse_qname(query)
    header = bytearray(query[:12])
    header[2] = 0x81  # QR=1, opcode=0, AA=0, TC=0, RD=1
    header[3] = 0x80 | NXDOMAIN
    counts = struct.pack("!HHHH", 1, 0, 0, 0)
    header[4:12] = counts
    return bytes(header) + query[12:end]


def extract_ips(data: bytes) -> list[str]:
    """Pulls A/AAAA answers out of a DNS response (best effort)."""
    ips: list[str] = []
    try:
        qd, an = struct.unpack("!HH", data[4:8])
        offset = 12
        for _ in range(qd):
            _, offset = parse_qname_from(data, offset)
            offset += 4
        for _ in range(an):
            if offset >= len(data):
                break
            if data[offset] & 0xC0 == 0xC0:
                offset += 2
            else:
                _, offset = parse_qname_from(data, offset)
            rtype, _rclass, _ttl, rdlength = struct.unpack("!HHIH", data[offset : offset + 10])
            offset += 10
            rdata = data[offset : offset + rdlength]
            offset += rdlength
            if rtype == 1 and rdlength == 4:
                ips.append(socket.inet_ntoa(rdata))
            elif rtype == 28 and rdlength == 16:
                ips.append(socket.inet_ntop(socket.AF_INET6, rdata))
    except Exception:  # noqa: BLE001 - malformed answers are simply ignored
        return ips
    return ips


def parse_qname_from(data: bytes, offset: int) -> tuple[str, int]:
    labels: list[str] = []
    while offset < len(data):
        length = data[offset]
        if length == 0:
            offset += 1
            break
        if length & 0xC0:
            offset += 2
            break
        labels.append(data[offset + 1 : offset + 1 + length].decode("latin-1"))
        offset += 1 + length
    return ".".join(labels), offset


class _UDPHandler(socketserver.BaseRequestHandler):
    def handle(self) -> None:
        data, sock = self.request
        response = self.server.filter.handle(data)  # type: ignore[attr-defined]
        if response:
            sock.sendto(response, self.client_address)


class _TCPHandler(socketserver.BaseRequestHandler):
    def handle(self) -> None:
        raw = self.request.recv(2)
        if len(raw) < 2:
            return
        length = struct.unpack("!H", raw)[0]
        data = self.request.recv(length)
        response = self.server.filter.handle(data)  # type: ignore[attr-defined]
        if response:
            self.request.sendall(struct.pack("!H", len(response)) + response)


class _UDPServer(socketserver.ThreadingUDPServer):
    allow_reuse_address = True
    daemon_threads = True


class _TCPServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


class DNSFilter:
    def __init__(
        self,
        allowlist,
        upstreams: list[str] | None = None,
        host: str = "127.0.0.1",
        port: int = 53,
        on_resolve=None,
    ):
        self.allowlist = allowlist
        self.upstreams = upstreams or ["9.9.9.9", "1.1.1.1"]
        self.host = host
        self.port = port
        self.on_resolve = on_resolve
        self.blocked = 0
        self.allowed = 0
        self.resolved: dict[str, set[str]] = {}
        self._udp: _UDPServer | None = None
        self._tcp: _TCPServer | None = None
        self._threads: list[threading.Thread] = []

    def set_allowlist(self, allowlist) -> None:
        self.allowlist = allowlist

    def handle(self, data: bytes) -> bytes:
        try:
            qname, _ = parse_qname(data)
        except ValueError:
            return b""
        if not self.allowlist.allows(qname):
            self.blocked += 1
            return build_nxdomain(data)
        self.allowed += 1
        for upstream in self.upstreams:
            try:
                with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
                    sock.settimeout(2.0)
                    sock.sendto(data, (upstream, 53))
                    answer, _ = sock.recvfrom(4096)
                for ip in extract_ips(answer):
                    self.resolved.setdefault(qname, set()).add(ip)
                if self.on_resolve:
                    self.on_resolve(qname, self.resolved.get(qname, set()))
                return answer
            except OSError:
                continue
        return build_nxdomain(data)

    def start(self) -> None:
        self._udp = _UDPServer((self.host, self.port), _UDPHandler)
        self._udp.filter = self  # type: ignore[attr-defined]
        self._tcp = _TCPServer((self.host, self.port), _TCPHandler)
        self._tcp.filter = self  # type: ignore[attr-defined]
        for server in (self._udp, self._tcp):
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            self._threads.append(thread)

    def stop(self) -> None:
        for server in (self._udp, self._tcp):
            if server:
                server.shutdown()
                server.server_close()
        self._udp = None
        self._tcp = None
        self._threads.clear()

    @property
    def running(self) -> bool:
        return self._udp is not None
