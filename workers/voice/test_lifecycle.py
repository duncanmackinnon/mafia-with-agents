import asyncio
import json
import base64
import time
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

# Tests must never load workspace credentials or connect to providers.
with patch('dotenv.load_dotenv'):
    import main


class SilentFrames:
    def __init__(self, *args, **kwargs):
        self.closed = False
    def __aiter__(self):
        return self
    async def __anext__(self):
        await asyncio.Future()
    async def aclose(self):
        self.closed = True


class ProviderSocket:
    def __init__(self, immediately_closed=False):
        self.closed = False
        self.immediately_closed = immediately_closed
    async def __aenter__(self):
        return self
    async def __aexit__(self, *args):
        await self.close()
    def __aiter__(self):
        return self
    async def __anext__(self):
        if self.immediately_closed:
            raise StopAsyncIteration
        await asyncio.Future()
    async def close(self):
        self.closed = True
    async def send(self, message):
        pass


class LifecycleTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.patches = [patch.object(main.rtc, 'Room'), patch.object(main.rtc, 'AudioSource')]
        self.native_room = self.patches[0].start().return_value
        self.source = self.patches[1].start().return_value
        self.source.queued_duration = 0.1
        self.source.aclose = AsyncMock()
        self.native_room.disconnect = AsyncMock()
        self.controller = SimpleNamespace(send=AsyncMock(), reserve=AsyncMock())
        self.room = main.VoiceRoom(self.controller, {'code': 'ROOM', 'gameId': 'game', 'phaseId': 'discussion', 'allowedSeatIds': ['alice', 'bob'], 'leaseUntil': time.time() * 1000 + 60000})

    async def asyncTearDown(self):
        await self.room.close()
        for patched in self.patches:
            patched.stop()

    async def test_stale_speech_settles_as_undispatched_and_clears_the_floor(self):
        await self.room.speak({'utteranceId': 'old', 'phaseId': 'night', 'text': 'Unspoken text.', 'voiceId': 'testvoice', 'seatId': 'bot', 'reservationId': 'receipt', 'maximumMicros': 1000})
        sent = [call.args[0] for call in self.controller.send.await_args_list]
        self.assertTrue(any(item.get('type') == 'settle' and item.get('undispatched') for item in sent))
        self.assertTrue(any(item.get('event', {}).get('type') == 'playback-ended' and item['event']['text'] == '' for item in sent))

    async def test_overlapping_cancel_freezes_watermark_before_queue_clear(self):
        self.room.gate.begin('speech')
        self.room.watermark.begin('speech')
        self.room.watermark.sent('speech', 24000)
        async def speaking():
            try:
                await asyncio.Future()
            finally:
                await asyncio.sleep(0)
        self.room.speech_task = asyncio.create_task(speaking())
        await asyncio.sleep(0)
        first = asyncio.create_task(self.room.cancel())
        await asyncio.sleep(0)
        self.source.queued_duration = 0
        await self.room.cancel()
        await first
        self.assertAlmostEqual(self.room.watermark.played('speech', 0), 0.9)

    async def test_stale_cancel_does_not_cancel_the_next_utterance(self):
        self.room.gate.begin('next')
        self.room.watermark.begin('next')
        await self.room.cancel('old')
        self.assertTrue(self.room.gate.accepts('next'))
        self.source.clear_queue.assert_not_called()

    async def test_phase_change_awaits_all_old_microphone_sessions_before_activation(self):
        stopped = []
        async def microphone(seat):
            try:
                await asyncio.Future()
            finally:
                stopped.append(seat)
        self.room.streams = {seat: asyncio.create_task(microphone(seat)) for seat in ['alice', 'bob']}
        await asyncio.sleep(0)
        await self.room.permissions({'phaseId': 'night', 'allowedSeatIds': []})
        self.assertCountEqual(stopped, ['alice', 'bob'])
        self.assertEqual(self.room.streams, {})

    async def test_closed_provider_stops_a_transmitter_blocked_waiting_for_frames(self):
        speech = ProviderSocket(immediately_closed=True)
        frames = SilentFrames()
        self.controller.reserve.return_value = {'reservation': {'reservationId': 'receipt'}, 'maximumMicros': 1000}
        with patch.object(main.rtc, 'AudioStream', return_value=frames), patch.object(main.websockets, 'connect', return_value=speech), patch.dict(main.os.environ, {'ELEVENLABS_API_KEY': 'fake-test-only'}):
            await asyncio.wait_for(self.room.transcribe('alice', object(), 'discussion'), 0.5)
        self.assertTrue(speech.closed)
        self.assertTrue(frames.closed)

    async def test_lease_denial_stops_metered_session_even_without_any_audio_frames(self):
        speech = ProviderSocket()
        frames = SilentFrames()
        self.controller.reserve.side_effect = [{'reservation': {'reservationId': 'receipt'}, 'maximumMicros': 1000}, {'reservation': None}]
        with patch.object(main.rtc, 'AudioStream', return_value=frames), patch.object(main.websockets, 'connect', return_value=speech), patch.object(main, 'STT_RENEW_AFTER_SECONDS', 0), patch.dict(main.os.environ, {'ELEVENLABS_API_KEY': 'fake-test-only'}):
            await asyncio.wait_for(self.room.transcribe('alice', object(), 'discussion'), 0.5)
        self.assertEqual(self.controller.reserve.await_count, 2)
        self.assertTrue(speech.closed)
        self.assertTrue(frames.closed)

    async def test_partial_human_captions_are_distinct_from_committed_transcript(self):
        class Captions(ProviderSocket):
            def __aiter__(self):
                async def events():
                    yield json.dumps({'message_type': 'partial_transcript', 'text': 'I suspect'})
                    yield json.dumps({'message_type': 'committed_transcript', 'text': 'I suspect no one yet.'})
                return events()
        frames = SilentFrames()
        self.controller.reserve.return_value = {'reservation': {'reservationId': 'receipt'}, 'maximumMicros': 1000}
        with patch.object(main.rtc, 'AudioStream', return_value=frames), patch.object(main.websockets, 'connect', return_value=Captions()), patch.dict(main.os.environ, {'ELEVENLABS_API_KEY': 'fake-test-only'}):
            await asyncio.wait_for(self.room.transcribe('alice', object(), 'discussion'), 0.5)
        events = [call.args[0]['event'] for call in self.controller.send.await_args_list if call.args[0]['type'] == 'event']
        self.assertEqual([(event['type'], event.get('text')) for event in events[:2]], [('human-caption', 'I suspect'), ('human-transcript', 'I suspect no one yet.')])
        self.assertTrue(all(event['seatId'] == 'alice' and event['phaseId'] == 'discussion' for event in events))

    async def test_playback_captions_contain_only_the_aligned_played_prefix(self):
        class Audio(ProviderSocket):
            def __init__(self):
                super().__init__()
                self.frames = iter([
                    json.dumps({'context_id': 'speech', 'audio': base64.b64encode(bytes(960)).decode(), 'alignment': {'chars': ['I', ' ', 'w'], 'charStartTimesMs': [0, 1000, 2000], 'charDurationsMs': [1, 1, 1]}}),
                    json.dumps({'isFinal': True}),
                ])
            async def recv(self):
                return next(self.frames)
        self.source.queued_duration = 0
        self.source.capture_frame = AsyncMock()
        self.source.wait_for_playout = AsyncMock()
        self.room.tts.acquire = AsyncMock(return_value=Audio())
        self.room.tts.release = AsyncMock()
        with patch.object(main.rtc, 'AudioFrame', return_value=object()):
            await self.room.speak({'utteranceId': 'speech', 'phaseId': 'discussion', 'text': 'I want evidence.', 'voiceId': 'testvoice', 'seatId': 'bot', 'reservationId': 'receipt', 'maximumMicros': 1000})
        events = [call.args[0]['event'] for call in self.controller.send.await_args_list if call.args[0]['type'] == 'event']
        progress = [event for event in events if event['type'] == 'playback-progress']
        self.assertEqual(len(progress), 1)
        self.assertEqual(progress[0]['text'], 'I')
        self.assertEqual(events[-1]['text'], 'I want evidence.')

    async def test_media_lease_expiry_closes_all_resources(self):
        self.room.set_lease(time.time() * 1000 + 1)
        await asyncio.wait_for(self.room.lease_task, 0.5)
        self.assertTrue(self.room.closed)
        self.assertTrue(self.room.tts.closed)
        self.source.aclose.assert_awaited_once()
        self.native_room.disconnect.assert_awaited_once()

    async def test_late_unused_reservation_is_refunded_after_timeout(self):
        class Socket:
            def __init__(self):
                self.send = AsyncMock()
            def __aiter__(self):
                async def items():
                    yield json.dumps({'type': 'reservation', 'code': 'ROOM', 'gameId': 'game', 'requestId': 'timed-out', 'reservation': {'reservationId': 'late'}})
                return items()
        socket = Socket()
        controller = main.Controller(socket)
        await controller.run()
        self.assertTrue(json.loads(socket.send.await_args.args[0])['undispatched'])

    async def test_controller_isolates_public_and_mafia_channels_for_the_same_room(self):
        lease = time.time() * 1000 + 60000
        messages = [
            json.dumps({'type': 'room.start', 'code': 'ROOM', 'channel': 'public', 'gameId': 'game', 'phaseId': 'night-1', 'roomName': 'mafia-r-g', 'url': 'wss://example.invalid', 'token': 'tok-pub', 'allowedSeatIds': [], 'leaseUntil': lease}),
            json.dumps({'type': 'room.start', 'code': 'ROOM', 'channel': 'mafia', 'gameId': 'game', 'phaseId': 'night-1', 'roomName': 'mafia-r-g-mafia-night-1', 'url': 'wss://example.invalid', 'token': 'tok-mafia', 'allowedSeatIds': ['alice'], 'leaseUntil': lease}),
            json.dumps({'type': 'room.stop', 'code': 'ROOM', 'channel': 'mafia'}),
        ]
        class Socket:
            def __init__(self):
                self.send = AsyncMock()
            def __aiter__(self):
                async def items():
                    for item in messages:
                        yield item
                return items()
        controller = main.Controller(Socket())
        self.native_room.connect = AsyncMock()
        self.native_room.local_participant = SimpleNamespace(publish_track=AsyncMock())
        with patch.object(main.rtc.LocalAudioTrack, 'create_audio_track', return_value=object()):
            await controller.run()
            self.assertIn(('ROOM', 'public'), controller.rooms)
            self.assertNotIn(('ROOM', 'mafia'), controller.rooms)
            self.assertEqual(controller.rooms[('ROOM', 'public')].channel, 'public')
            await controller.close()

    async def test_muted_seat_reactivates_when_republishing_fresh_unmuted_track_after_night(self):
        handlers = {}
        def on(name):
            def register(fn):
                handlers[name] = fn
                return fn
            return register
        self.native_room.on = on
        self.native_room.connect = AsyncMock()
        self.native_room.local_participant = SimpleNamespace(publish_track=AsyncMock())
        activated = []
        async def fake_transcribe(seat, track, phase_id):
            activated.append((seat, track, phase_id))
            await asyncio.Future()

        room = main.VoiceRoom(self.controller, {
            'code': 'ROOM', 'gameId': 'game', 'phaseId': 'opening', 'url': 'wss://example.invalid', 'token': 'tok',
            'allowedSeatIds': ['alice'], 'leaseUntil': time.time() * 1000 + 60000,
        })
        try:
            with patch.object(main.rtc.LocalAudioTrack, 'create_audio_track', return_value=object()), \
                 patch.object(room, 'transcribe', side_effect=fake_transcribe):
                await room.start()
                alice = SimpleNamespace(identity='alice')
                track1 = SimpleNamespace(kind=main.rtc.TrackKind.KIND_AUDIO)
                pub1 = SimpleNamespace(kind=main.rtc.TrackKind.KIND_AUDIO, muted=False)
                handlers['track_subscribed'](track1, pub1, alice)
                await asyncio.sleep(0)
                self.assertEqual(len(activated), 1)

                # Night 1: browser mutes mic, then LiveKit unpublishes track or user leaves public room.
                handlers['track_muted'](alice, pub1)
                self.assertIn('alice', room.muted)
                handlers['track_unsubscribed'](track1, pub1, alice)
                self.assertNotIn('alice', room.muted)
                await room.permissions({'phaseId': 'night-1', 'allowedSeatIds': []})

                # Also verify a seat left in self.muted is cleared when a fresh unmuted track subscribes.
                room.muted.add('alice')
                await room.permissions({'phaseId': 'day-1', 'allowedSeatIds': ['alice']})
                track2 = SimpleNamespace(kind=main.rtc.TrackKind.KIND_AUDIO)
                pub2 = SimpleNamespace(kind=main.rtc.TrackKind.KIND_AUDIO, muted=False)
                handlers['track_subscribed'](track2, pub2, alice)
                await asyncio.sleep(0)
                self.assertNotIn('alice', room.muted)
                self.assertEqual(len(activated), 2)
                self.assertEqual(activated[-1], ('alice', track2, 'day-1'))

                # Participant disconnect clears muted state as well.
                handlers['track_muted'](alice, pub2)
                self.assertIn('alice', room.muted)
                handlers['participant_disconnected'](alice)
                self.assertNotIn('alice', room.muted)
        finally:
            await room.close()

    async def test_warm_skips_while_human_mic_is_active_and_missing_mafia_cancel_preserves_public(self):
        self.room.tts.warm = AsyncMock()
        self.room.streams['alice'] = asyncio.create_task(asyncio.sleep(60))
        try:
            self.room.warm('voiceA')
            await asyncio.sleep(0)
            self.room.tts.warm.assert_not_awaited()
        finally:
            self.room.streams['alice'].cancel()
            await asyncio.gather(self.room.streams['alice'], return_exceptions=True)
            self.room.streams.clear()

        lease = time.time() * 1000 + 60000
        messages = [
            json.dumps({'type': 'room.start', 'code': 'ROOM', 'channel': 'public', 'gameId': 'game', 'phaseId': 'day-1', 'roomName': 'mafia-r-g', 'url': 'wss://example.invalid', 'token': 'tok-pub', 'allowedSeatIds': [], 'leaseUntil': lease}),
            json.dumps({'type': 'cancel', 'code': 'ROOM', 'channel': 'mafia'}),
        ]
        class Socket:
            def __init__(self):
                self.send = AsyncMock()
            def __aiter__(self):
                async def items():
                    for item in messages:
                        yield item
                return items()
        controller = main.Controller(Socket())
        self.native_room.connect = AsyncMock()
        self.native_room.local_participant = SimpleNamespace(publish_track=AsyncMock())
        with patch.object(main.rtc.LocalAudioTrack, 'create_audio_track', return_value=object()):
            await controller.run()
            pub = controller.rooms[('ROOM', 'public')]
            self.assertFalse(pub.gate.cancelled)
            await controller.close()

    async def test_transcribe_reconnects_after_transient_websocket_drop_without_failing_room(self):
        attempts = 0
        class ReconnectingSpeech(ProviderSocket):
            def __init__(self, fail):
                super().__init__()
                self.fail = fail
            def __aiter__(self):
                async def events():
                    if self.fail:
                        raise main.websockets.exceptions.ConnectionClosedError(None, None)
                    yield json.dumps({'message_type': 'committed_transcript', 'text': 'Recovered after socket drop.'})
                return events()

        def connect(*args, **kwargs):
            nonlocal attempts
            attempts += 1
            return ReconnectingSpeech(fail=(attempts == 1))

        frames = SilentFrames()
        self.controller.reserve.return_value = {'reservation': {'reservationId': 'receipt'}, 'maximumMicros': 1000}
        with patch.object(main.rtc, 'AudioStream', return_value=frames), \
             patch.object(main.websockets, 'connect', side_effect=connect), \
             patch.object(main, 'STT_RECONNECT_DELAY_SECONDS', 0.01), \
             patch.dict(main.os.environ, {'ELEVENLABS_API_KEY': 'fake-test-only'}), \
             self.assertLogs('mafia.voice', level='WARNING'):
            await asyncio.wait_for(self.room.transcribe('alice', object(), 'discussion'), 1.0)
        self.assertEqual(attempts, 2)
        sent = [call.args[0] for call in self.controller.send.await_args_list]
        self.assertFalse(any(item.get('type') == 'failure' for item in sent))
        transcripts = [item['event']['text'] for item in sent if item.get('type') == 'event' and item['event']['type'] == 'human-transcript']
        self.assertEqual(transcripts, ['Recovered after socket drop.'])
