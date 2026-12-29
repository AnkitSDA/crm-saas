"""Small in-memory limiter. Per process: use Redis if you run several workers."""
import time
from collections import defaultdict, deque
from fastapi import HTTPException

WINDOW = 15 * 60
_hits: dict[str, deque] = defaultdict(deque)


def throttle(key: str, limit: int):
    now = time.monotonic()
    if len(_hits) > 10000:
        for k in [k for k, q in list(_hits.items()) if not q or q[-1] < now - WINDOW]:
            _hits.pop(k, None)
    q = _hits[key]
    while q and q[0] < now - WINDOW:
        q.popleft()
    if len(q) >= limit:
        raise HTTPException(429, "Too many attempts. Try again in 15 minutes.")
    q.append(now)


def clear(key: str):
    _hits.pop(key, None)