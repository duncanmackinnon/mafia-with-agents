"""Exercise real WebSocket framing without LiveKit rooms or paid synthesis."""
import asyncio
import base64
import json
import unittest
from unittest.mock import AsyncMock, Mock, patch

import websockets

from connections import VoiceConnections
from main import VoiceRoom
from protocol import PlaybackWatermark, SpeechGate


class SpeechTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.requests = []
        self.server = await websockets.serve(self.synthesize, '127.0.0.1', 0)
        self.addAsyncCleanup(self.server.wait_closed)
        self.addCleanup(self.server.close)
        port = self.server.sockets[0].getsockname()[1]

        async def connect(voice):
            return await websockets.connect(f'ws://127.0.0.1:{port}')

        room = self.room = VoiceRoom.__new__(VoiceRoom)
        room.gate, room.watermark = SpeechGate(), PlaybackWatermark()
        room.code, room.phase_id, room.game_id = 'TEST', 'day', 'game'
        room.closed, room.start_task = False, None
        room.source = Mock(queued_duration=0, capture_frame=AsyncMock(), wait_for_playout=AsyncMock())
        room.controller = Mock(send=AsyncMock())
        room.tts = VoiceConnections(connect)
        self.addAsyncCleanup(room.tts.close)

    async def synthesize(self, socket):
        request = []
        self.requests.append(request)
        async for raw in socket:
            item = json.loads(raw)
            request.append(item)
            if getattr(self, 'reject_first', 0) > 0 and len(self.requests) <= self.reject_first:
                if item.get('text') == '':
                    await socket.send(json.dumps({'error': 'too_many_concurrent_requests', 'code': 1008, 'message': 'Too many concurrent connections'}))
                    return
                continue
            if item.get('text', '').strip():
                await socket.send(json.dumps({'audio': base64.b64encode(bytes(960)).decode()}))
            if item.get('text') == '' and not getattr(self, 'stall', False):
                await socket.send(json.dumps({'isFinal' if len(self.requests) == 1 else 'is_final': True}))
                return

    async def test_two_lines_on_same_voice_end_without_waiting_for_idle_timeout(self):
        await self.room.tts.warm('voice')
        for i, text in enumerate(['First.', 'Second.']):
            message = dict(utteranceId=str(i), phaseId='day', seatId='bot', text=text,
                           voiceId='voice', reservationId=str(i), maximumMicros=1000)
            await asyncio.wait_for(self.room.speak(message), 2)
            self.assertEqual(self.requests[i], [{'text': ' '}, {'text': text + ' '}, {'text': ''}])
        events = [call.args[0] for call in self.room.controller.send.await_args_list]
        self.assertFalse(any(e['type'] == 'failure' for e in events))
        self.assertEqual([e['confirmed'] for e in events if e['type'] == 'settle'], [True, True])
        self.assertEqual([e['event']['text'] for e in events if e.get('event', {}).get('type') == 'playback-ended'],
                         ['First.', 'Second.'])
        self.assertEqual(self.room.source.wait_for_playout.await_count, 2)
        self.assertEqual(self.room.source.capture_frame.await_count, 2)

    async def test_slow_playback_does_not_consume_receive_timeout(self):
        async def slow_capture(frame):
            await asyncio.sleep(0.2)

        self.room.source.capture_frame.side_effect = slow_capture
        with patch('main.TTS_RECEIVE_TIMEOUT_SECONDS', 0.1):
            await self.room.speak(dict(utteranceId='slow', phaseId='day', seatId='bot', text='Slow.',
                                       voiceId='voice', reservationId='slow', maximumMicros=1000))
        self.room.source.wait_for_playout.assert_awaited_once()
        self.assertEqual(self.room.controller.send.await_args.args[0]['event']['text'], 'Slow.')

    async def test_stalled_stream_does_not_confirm_an_unfinished_line(self):
        self.stall = True
        with patch('main.TTS_RECEIVE_TIMEOUT_SECONDS', 0.1), self.assertLogs('mafia.voice', level='ERROR'):
            await self.room.speak(dict(utteranceId='stall', phaseId='day', seatId='bot', text='Unconfirmed.',
                                       voiceId='voice', reservationId='stall', maximumMicros=1000))
        events = [call.args[0] for call in self.room.controller.send.await_args_list]
        self.assertEqual([e['confirmed'] for e in events if e['type'] == 'settle'], [False])
        self.assertEqual(events[-1]['type'], 'failure')
        self.assertNotIn('voice', self.room.tts.entries)

    async def test_transient_provider_rejection_before_audio_retries_on_fresh_socket(self):
        self.reject_first = 1
        with patch('main.TTS_RETRY_DELAY_SECONDS', 0.01), self.assertLogs('mafia.voice', level='WARNING') as logs:
            await self.room.speak(dict(utteranceId='retry-1', phaseId='day', seatId='bot', text='Recovered.',
                                       voiceId='voice', reservationId='retry-1', maximumMicros=1000))
        events = [call.args[0] for call in self.room.controller.send.await_args_list]
        self.assertFalse(any(e['type'] == 'failure' for e in events))
        self.assertEqual([e['confirmed'] for e in events if e['type'] == 'settle'], [True])
        self.assertEqual(events[-1]['event']['text'], 'Recovered.')
        self.assertEqual(len(self.requests), 2)
        self.assertTrue(any('Too many concurrent connections' in line for line in logs.output))

    async def test_repeated_provider_rejection_logs_detail_and_reports_failure(self):
        self.reject_first = 2
        with patch('main.TTS_RETRY_DELAY_SECONDS', 0.01), self.assertLogs('mafia.voice', level='ERROR') as logs:
            await self.room.speak(dict(utteranceId='reject-2', phaseId='day', seatId='bot', text='Denied.',
                                       voiceId='voice', reservationId='reject-2', maximumMicros=1000))
        events = [call.args[0] for call in self.room.controller.send.await_args_list]
        self.assertEqual(events[-1]['type'], 'failure')
        self.assertTrue(any('Too many concurrent connections' in line for line in logs.output))
