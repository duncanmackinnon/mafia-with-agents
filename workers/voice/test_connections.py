import asyncio
import unittest
from types import SimpleNamespace
from connections import VoiceConnections


class Socket:
    def __init__(self):
        self.closed = False
        self.state = SimpleNamespace(name='OPEN')
        self.sent = []
        self.closed_event = asyncio.Event()

    async def close(self):
        self.closed = True
        self.state.name = 'CLOSED'
        self.closed_event.set()


class ConnectionsTests(unittest.IsolatedAsyncioTestCase):
    async def test_warming_sends_no_synthesis_text_and_acquire_reuses_connection(self):
        calls = []
        async def connect(voice):
            calls.append(voice)
            return Socket()
        pool = VoiceConnections(connect)
        try:
            await pool.warm('voiceA')
            socket = await pool.acquire('voiceA')
            self.assertEqual(calls, ['voiceA'])
            self.assertEqual(socket.sent, [])
            await pool.release('voiceA')
        finally:
            await pool.close()
        self.assertTrue(socket.closed)

    async def test_two_connection_limit_never_evicts_active_voice(self):
        sockets = {}
        async def connect(voice):
            sockets[voice] = Socket()
            return sockets[voice]
        pool = VoiceConnections(connect)
        try:
            active = await pool.acquire('active')
            await pool.warm('next')
            await pool.warm('replacement')
            self.assertEqual(len(pool.entries), 2)
            self.assertFalse(active.closed)
            self.assertTrue(sockets['next'].closed)
        finally:
            await pool.close()

    async def test_idle_and_broken_connections_are_closed(self):
        async def connect(voice):
            return Socket()
        pool = VoiceConnections(connect, idle_seconds=0.02)
        try:
            socket = await pool.acquire('voice')
            await pool.release('voice', broken=True)
            self.assertTrue(socket.closed)
            idle = await pool.acquire('idle')
            await pool.release('idle')
            await asyncio.wait_for(idle.closed_event.wait(), 0.5)
            self.assertTrue(idle.closed)
            self.assertEqual(pool.entries, {})
        finally:
            await pool.close()

    async def test_shutdown_cancels_an_unfinished_preconnection(self):
        cancelled = asyncio.Event()
        async def connect(voice):
            try:
                await asyncio.Future()
            finally:
                cancelled.set()
        pool = VoiceConnections(connect)
        warm = asyncio.create_task(pool.warm('pending'))
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        await pool.close()
        await asyncio.gather(warm, return_exceptions=True)
        self.assertTrue(cancelled.is_set())
        self.assertEqual(pool.entries, {})

    async def test_drain_idle_closes_only_idle_sockets(self):
        sockets = {}
        async def connect(voice):
            sockets[voice] = Socket()
            return sockets[voice]
        pool = VoiceConnections(connect)
        try:
            active = await pool.acquire('active')
            await pool.warm('idle')
            await pool.drain_idle()
            self.assertFalse(active.closed)
            self.assertTrue(sockets['idle'].closed)
            self.assertEqual(list(pool.entries.keys()), ['active'])
        finally:
            await pool.close()
