"""Read a requested symbol from a Tongdaxin exchange day archive."""

import io
import math
import struct
import zipfile

from .transport import UpstreamError

# File layouts: https://github.com/jing2uo/tdx2db (tdx/merge.go)
_CODE_SIZE = 150
_BAR_SIZE = 512
_MAX_MEMBER = 32 * 1024 * 1024


def read_day(content, day, code):
    market = code.exchange.lower()
    stem = f"{market}{day:%y%m%d}"
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            members = [archive.getinfo(stem + ext) for ext in (".cod", ".md1")]
            if any(member.file_size > _MAX_MEMBER for member in members):
                raise UpstreamError("oversized exchange archive")
            symbols, prices = (archive.read(member) for member in members)
    except (KeyError, zipfile.BadZipFile, RuntimeError) as exc:
        raise UpstreamError("malformed exchange archive") from exc
    if len(symbols) % _CODE_SIZE or len(prices) % _BAR_SIZE or len(symbols) // _CODE_SIZE != len(prices) // _BAR_SIZE:
        raise UpstreamError("incomplete exchange archive")

    target = code.digits.encode("ascii")
    for offset in range(0, len(symbols), _CODE_SIZE):
        if symbols[offset:offset + 6] != target:
            continue
        slot = struct.unpack_from("<H", symbols, offset + 32)[0]
        start = slot * _BAR_SIZE
        if start + _BAR_SIZE > len(prices):
            raise UpstreamError("invalid exchange archive offset")
        prev, opened, high, low, close = struct.unpack_from("<5d", prices, start + 4)
        amount = struct.unpack_from("<d", prices, start + 72)[0]
        volume = struct.unpack_from("<Q", prices, start + 56)[0]
        if not all(math.isfinite(v) for v in (prev, opened, high, low, close, amount)):
            raise UpstreamError("invalid numeric quote")
        if close <= 0:
            return None
        return dict(
            code=code.canonical, date=day.isoformat(), prev_close=round(prev, 4),
            open=round(opened, 4), high=round(high, 4), low=round(low, 4), close=round(close, 4),
            volume_shares=volume, amount_yuan=round(amount, 2),
        )
    return None
