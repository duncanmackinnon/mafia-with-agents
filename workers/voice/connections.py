"""At most two short-lived TTS preconnections. Warming submits no billable text."""
import asyncio
import contextlib
import time
from dataclasses import dataclass


@dataclass
class Entry:
    task: asyncio.Task
    touched: float
    busy: bool = False


class VoiceConnections:
    def __init__(self, connector, capacity=2, idle_seconds=5):
        self.connector, self.capacity, self.idle_seconds = connector, capacity, idle_seconds
        self.entries = {}
        self.lock = asyncio.Lock()
        self.closed = False
        self.cleaner = asyncio.create_task(self._clean())

    async def _close_entry(self, entry):
        if not entry.task.done():
            entry.task.cancel()
        result = await asyncio.gather(entry.task, return_exceptions=True)
        socket = result[0]
        if not isinstance(socket, BaseException):
            with contextlib.suppress(Exception):
                await asyncio.wait_for(socket.close(), 1)

    async def _entry(self, voice_id, busy=False):
        async with self.lock:
            if self.closed:
                raise RuntimeError('Voice connections are closed')
            entry = self.entries.get(voice_id)
            if entry and entry.task.done() and not entry.task.cancelled():
                if entry.task.exception() or getattr(getattr(entry.task.result(), 'state', None), 'name', 'OPEN') != 'OPEN':
                    self.entries.pop(voice_id)
                    await self._close_entry(entry)
                    entry = None
            if entry is None:
                if len(self.entries) >= self.capacity:
                    idle = [(key, value) for key, value in self.entries.items() if not value.busy]
                    if not idle:
                        raise RuntimeError('All voice connections are active')
                    key, old = min(idle, key=lambda item: item[1].touched)
                    self.entries.pop(key)
                    await self._close_entry(old)
                entry = Entry(asyncio.create_task(self.connector(voice_id)), time.monotonic(), busy)
                self.entries[voice_id] = entry
            entry.busy = entry.busy or busy
            entry.touched = time.monotonic()
            return entry

    async def warm(self, voice_id):
        entry = await self._entry(voice_id)
        await asyncio.shield(entry.task)

    async def acquire(self, voice_id):
        entry = await self._entry(voice_id, True)
        try:
            return await asyncio.shield(entry.task)
        except BaseException:
            entry.busy = False
            raise

    async def release(self, voice_id, broken=False):
        async with self.lock:
            entry = self.entries.get(voice_id)
            if not entry:
                return
            entry.busy, entry.touched = False, time.monotonic()
            if broken:
                self.entries.pop(voice_id)
                await self._close_entry(entry)

    async def _clean(self):
        try:
            while not self.closed:
                await asyncio.sleep(min(1, self.idle_seconds))
                if self.closed:
                    return
                async with self.lock:
                    for voice_id, entry in list(self.entries.items()):
                        if not entry.busy and time.monotonic() - entry.touched >= self.idle_seconds:
                            self.entries.pop(voice_id)
                            await self._close_entry(entry)
        except asyncio.CancelledError:
            pass

    async def drain_idle(self):
        async with self.lock:
            idle = [(voice_id, entry) for voice_id, entry in list(self.entries.items()) if not entry.busy]
            for voice_id, _ in idle:
                self.entries.pop(voice_id, None)
        if idle:
            await asyncio.gather(*(self._close_entry(entry) for _, entry in idle), return_exceptions=True)

    async def close(self):
        self.closed = True
        self.cleaner.cancel()
        await asyncio.gather(self.cleaner, return_exceptions=True)
        async with self.lock:
            entries = list(self.entries.values())
            self.entries.clear()
        await asyncio.gather(*(self._close_entry(entry) for entry in entries), return_exceptions=True)
