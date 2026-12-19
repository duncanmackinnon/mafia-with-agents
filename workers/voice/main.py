"""Shared microphone transport. No roles, agent memories, or game authority live here."""
import asyncio
import base64
import contextlib
import json
import logging
import os
import time
import uuid
from urllib.parse import urlencode

import websockets
import webrtcvad
from dotenv import load_dotenv
from livekit import rtc
from protocol import PlaybackWatermark, SpeechGate, VoiceActivity, completed_text, frame_rms
from connections import VoiceConnections

load_dotenv()
LOG = logging.getLogger('mafia.voice')
STT_RENEW_AFTER_SECONDS = 6
STT_RECONNECT_DELAY_SECONDS = 0.25
TTS_RECEIVE_TIMEOUT_SECONDS = 10
TTS_RETRY_DELAY_SECONDS = 0.45
VAD_MODE = max(0, min(3, int(os.environ.get('VOICE_VAD_MODE', '3'))))
VAD_MIN_RMS = max(0, int(os.environ.get('VOICE_VAD_MIN_RMS', '550')))
VAD_PLAYBACK_MULTIPLIER = float(os.environ.get('VOICE_VAD_PLAYBACK_MULTIPLIER', '1.8'))


class Controller:
    def __init__(self, socket):
        self.socket = socket
        self.rooms = {}
        self.requests = {}

    async def send(self, value):
        await self.socket.send(json.dumps(value))

    async def reserve(self, room, seat_id, seconds=10):
        request_id = str(uuid.uuid4())
        future = asyncio.get_running_loop().create_future()
        self.requests[request_id] = future
        try:
            await self.send({'type': 'reserve', 'code': room.code, 'channel': room.channel, 'gameId': room.game_id,
                             'phaseId': room.phase_id, 'seatId': seat_id, 'seconds': seconds, 'requestId': request_id})
            return await asyncio.wait_for(future, timeout=3)
        finally:
            self.requests.pop(request_id, None)

    async def run(self):
        async for raw in self.socket:
            message = json.loads(raw)
            kind, code = message.get('type'), message.get('code')
            has_channel = 'channel' in message and message.get('channel') is not None
            channel = message.get('channel', 'public')
            key = (code, channel)
            if kind == 'reservation':
                future = self.requests.get(message.get('requestId'))
                if future and not future.done():
                    future.set_result(message)
                elif message.get('reservation'):
                    await self.send({'type': 'settle', 'code': message['code'], 'channel': message.get('channel', 'public'),
                                     'gameId': message['gameId'],
                                     'reservationId': message['reservation']['reservationId'], 'undispatched': True})
            elif kind == 'room.start':
                old = self.rooms.pop(key, None)
                if old:
                    await old.close()
                for (room_code, _), existing in list(self.rooms.items()):
                    if room_code == code:
                        await existing.tts.drain_idle()
                room = VoiceRoom(self, message)
                self.rooms[key] = room
                room.start_task = asyncio.create_task(room.start())
            elif kind == 'cancel':
                targets = ([self.rooms[key]] if key in self.rooms else []) if has_channel else [
                    room for (room_code, _), room in list(self.rooms.items()) if room_code == code
                ]
                for room in targets:
                    await room.cancel(message.get('utteranceId'))
            elif kind == 'room.stop':
                keys = [key] if has_channel else [k for k in list(self.rooms.keys()) if k[0] == code]
                for target_key in keys:
                    room = self.rooms.pop(target_key, None)
                    if room:
                        await room.close()
            elif key in self.rooms:
                room = self.rooms[key]
                if kind == 'room.permissions':
                    await room.permissions(message)
                elif kind == 'speak':
                    await room.cancel()
                    room.speech_task = asyncio.create_task(room.speak(message))
                elif kind == 'warm':
                    if message.get('gameId') == room.game_id and message.get('phaseId') == room.phase_id:
                        room.warm(message['voiceId'])
                elif kind == 'room.lease':
                    if message.get('gameId') == room.game_id:
                        room.set_lease(message['leaseUntil'])

    async def close(self):
        for future in self.requests.values():
            if not future.done():
                future.cancel()
        await asyncio.gather(*(room.close() for room in list(self.rooms.values())), return_exceptions=True)
        self.rooms.clear()


class VoiceRoom:
    channel = 'public'

    def __init__(self, controller, config):
        self.controller, self.config = controller, config
        self.code, self.game_id, self.phase_id = config['code'], config['gameId'], config['phaseId']
        self.channel = config.get('channel', 'public')
        self.allowed = set(config['allowedSeatIds'])
        self.room = rtc.Room()
        self.source = rtc.AudioSource(24000, 1, queue_size_ms=100)
        self.tracks, self.streams = {}, {}
        self.muted = set()
        self.speech_task = self.start_task = None
        self.gate = SpeechGate()
        self.closed = False
        self.watermark = PlaybackWatermark()
        self.lease_task = None
        self.warm_tasks = set()
        self.tts = VoiceConnections(self.connect_voice)
        self.set_lease(config['leaseUntil'])

    def set_lease(self, lease_until):
        if self.lease_task:
            self.lease_task.cancel()
        async def expires():
            await asyncio.sleep(max(0, lease_until / 1000 - time.time() - 0.15))
            await self.close()
            with contextlib.suppress(Exception):
                await self.controller.send({'type': 'failure', 'code': self.code, 'channel': self.channel, 'gameId': self.game_id})
        self.lease_task = asyncio.create_task(expires())

    async def connect_voice(self, voice_id):
        if not voice_id or not voice_id.isalnum() or len(voice_id) > 100:
            raise ValueError('Invalid voice identifier')
        endpoint = f'wss://api.elevenlabs.io/v1/text-to-speech/{voice_id}/stream-input?model_id=eleven_flash_v2_5&output_format=pcm_24000&sync_alignment=true&auto_mode=true'
        return await websockets.connect(endpoint, additional_headers={'xi-api-key': os.environ['ELEVENLABS_API_KEY']}, max_size=4_194_304, open_timeout=5, close_timeout=1)

    def warm(self, voice_id):
        if self.closed or self.streams:
            return
        async def prepare():
            with contextlib.suppress(Exception):
                await self.tts.warm(voice_id)
        task = asyncio.create_task(prepare())
        self.warm_tasks.add(task)
        task.add_done_callback(self.warm_tasks.discard)

    async def event(self, kind, phase_id=None, **extra):
        await self.controller.send({'type': 'event', 'code': self.code, 'channel': self.channel, 'gameId': self.game_id,
                                   'event': {'type': kind, 'code': self.code, 'channel': self.channel, 'gameId': self.game_id,
                                             'phaseId': phase_id or self.phase_id, **extra}})

    async def settle(self, reservation_id, maximum, confirmed=False, undispatched=False):
        await self.controller.send({'type': 'settle', 'code': self.code, 'channel': self.channel, 'gameId': self.game_id,
                                   'reservationId': reservation_id, 'maximumMicros': maximum,
                                   'confirmed': confirmed, 'undispatched': undispatched})

    async def start(self):
        @self.room.on('track_subscribed')
        def subscribed(track, publication, participant):
            if track.kind != rtc.TrackKind.KIND_AUDIO:
                return
            seat = participant.identity
            if seat.startswith('ai-'):
                return
            self.tracks[seat] = track
            if publication.muted:
                self.muted.add(seat)
            else:
                self.muted.discard(seat)
            self.activate(seat)

        @self.room.on('track_unsubscribed')
        def unsubscribed(track, publication, participant):
            if track.kind != rtc.TrackKind.KIND_AUDIO:
                return
            seat = participant.identity
            if self.tracks.get(seat) is track:
                self.tracks.pop(seat, None)
                self.muted.discard(seat)
                task = self.streams.pop(seat, None)
                if task:
                    task.cancel()

        @self.room.on('participant_disconnected')
        def disconnected(participant):
            seat = participant.identity
            self.tracks.pop(seat, None)
            self.muted.discard(seat)
            task = self.streams.pop(seat, None)
            if task:
                task.cancel()

        @self.room.on('track_muted')
        def muted(participant, publication):
            if getattr(publication, 'kind', rtc.TrackKind.KIND_AUDIO) != rtc.TrackKind.KIND_AUDIO:
                return
            seat = participant.identity
            self.muted.add(seat)
            task = self.streams.pop(seat, None)
            if task:
                task.cancel()

        @self.room.on('track_unmuted')
        def unmuted(participant, publication):
            if getattr(publication, 'kind', rtc.TrackKind.KIND_AUDIO) != rtc.TrackKind.KIND_AUDIO:
                return
            self.muted.discard(participant.identity)
            self.activate(participant.identity)

        try:
            await self.room.connect(self.config['url'], self.config['token'])
            track = rtc.LocalAudioTrack.create_audio_track('Mafia agents', self.source)
            await self.room.local_participant.publish_track(track, rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_MICROPHONE))
        except Exception:
            LOG.exception('Media room connection failed')
            await self.controller.send({'type': 'failure', 'code': self.code, 'channel': self.channel, 'gameId': self.game_id})

    def activate(self, seat):
        if not self.closed and seat not in self.muted and seat in self.allowed and seat in self.tracks and seat not in self.streams:
            task = asyncio.create_task(self.transcribe(seat, self.tracks[seat], self.phase_id))
            self.streams[seat] = task
            task.add_done_callback(lambda finished: self.streams.pop(seat, None) if self.streams.get(seat) is finished else None)

    async def permissions(self, message):
        phase_changed = self.phase_id != message['phaseId']
        self.phase_id = message['phaseId']
        self.allowed = set(message['allowedSeatIds'])
        stopped = []
        for seat, task in list(self.streams.items()):
            if seat not in self.allowed or phase_changed:
                self.streams.pop(seat, None)
                task.cancel()
                stopped.append(task)
        if phase_changed or not self.allowed:
            await self.cancel()
            await self.tts.drain_idle()
        await asyncio.gather(*stopped, return_exceptions=True)
        for seat in self.allowed:
            self.activate(seat)

    async def transcribe(self, seat, track, phase_id):
        lease = None
        dispatched = False
        vad = webrtcvad.Vad(VAD_MODE)
        activity = VoiceActivity()
        key = os.environ['ELEVENLABS_API_KEY']
        endpoint = 'wss://api.elevenlabs.io/v1/speech-to-text/realtime?' + urlencode({
            'model_id': 'scribe_v2_realtime', 'audio_format': 'pcm_16000',
            'commit_strategy': 'vad', 'vad_silence_threshold_secs': 0.4,
        })
        stream = rtc.AudioStream(track, sample_rate=16000, num_channels=1, frame_size_ms=30, capacity=40)
        lease_started = 0.0
        consecutive_drops = 0
        try:
            lease = await self.controller.reserve(self, seat)
            if not lease.get('reservation'):
                return
            if self.closed or seat not in self.allowed or phase_id != self.phase_id:
                return
            lease_started = time.monotonic()
            dispatched = True
            while not self.closed and seat not in self.muted and seat in self.allowed and phase_id == self.phase_id:
                if consecutive_drops > 0 and time.monotonic() - lease_started >= STT_RENEW_AFTER_SECONDS:
                    previous = lease
                    renewal_started = time.monotonic()
                    renewed = await self.controller.reserve(self, seat)
                    if not renewed.get('reservation'):
                        return
                    lease, lease_started = renewed, renewal_started
                    await self.settle(previous['reservation']['reservationId'], previous['maximumMicros'], True)
                    if self.closed or seat in self.muted or seat not in self.allowed or phase_id != self.phase_id:
                        return
                lease_denied = False
                stream_ended = False
                connected_at = time.monotonic()
                try:
                    async with websockets.connect(endpoint, additional_headers={'xi-api-key': key}, max_size=1_048_576, open_timeout=5) as speech:
                        async def renew_lease():
                            nonlocal lease, lease_started, lease_denied
                            try:
                                while True:
                                    await asyncio.sleep(max(0, STT_RENEW_AFTER_SECONDS - (time.monotonic() - lease_started)))
                                    previous = lease
                                    renewal_started = time.monotonic()
                                    renewed = await self.controller.reserve(self, seat)
                                    if not renewed.get('reservation'):
                                        lease_denied = True
                                        await speech.close()
                                        return
                                    lease, lease_started = renewed, renewal_started
                                    await self.settle(previous['reservation']['reservationId'], previous['maximumMicros'], True)
                            except (Exception, asyncio.CancelledError):
                                await speech.close()
                                raise

                        async def receive():
                            caption_at = 0
                            async for raw in speech:
                                result = json.loads(raw)
                                if result.get('message_type') == 'partial_transcript':
                                    text = result.get('text', '').strip()
                                    stamp = time.monotonic()
                                    if text and stamp - caption_at >= 0.25 and seat in self.allowed and phase_id == self.phase_id:
                                        caption_at = stamp
                                        await self.event('human-caption', phase_id, seatId=seat, text=text[:2000])
                                elif result.get('message_type') in ('committed_transcript', 'committed_transcript_with_timestamps'):
                                    text = result.get('text', '').strip()
                                    if text and seat in self.allowed and phase_id == self.phase_id:
                                        await self.event('human-transcript', phase_id, seatId=seat, text=text[:2000])
                                elif 'error' in result.get('message_type', ''):
                                    detail = result.get('error') or result.get('message') or result.get('message_type')
                                    raise RuntimeError(f'Transcription provider rejected the audio stream: {detail}')

                        async def transmit():
                            nonlocal stream_ended
                            async for frame_event in stream:
                                if seat not in self.allowed or phase_id != self.phase_id:
                                    stream_ended = True
                                    break
                                pcm = bytes(frame_event.frame.data)
                                if len(pcm) == 960:
                                    agent_playing = bool(self.speech_task and not self.speech_task.done())
                                    min_rms = VAD_MIN_RMS * VAD_PLAYBACK_MULTIPLIER if agent_playing else VAD_MIN_RMS
                                    voiced = frame_rms(pcm) >= min_rms and vad.is_speech(pcm, 16000)
                                    change = activity.push(voiced)
                                    if change is not None:
                                        await self.event('human-speaking', phase_id, seatId=seat, speaking=change)
                                await speech.send(json.dumps({'message_type': 'input_audio_chunk',
                                                              'audio_base_64': base64.b64encode(pcm).decode(), 'sample_rate': 16000}))
                            stream_ended = True

                        tasks = [asyncio.create_task(receive()), asyncio.create_task(renew_lease()), asyncio.create_task(transmit())]
                        try:
                            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                            for task in done:
                                task.result()
                        finally:
                            for task in tasks:
                                task.cancel()
                            await asyncio.gather(*tasks, return_exceptions=True)
                    break
                except websockets.exceptions.ConnectionClosed as error:
                    if lease_denied or stream_ended or self.closed or seat in self.muted or seat not in self.allowed or phase_id != self.phase_id:
                        break
                    if time.monotonic() - connected_at >= 5:
                        consecutive_drops = 0
                    consecutive_drops += 1
                    if consecutive_drops > 3:
                        raise
                    LOG.warning('Microphone transcription stream closed (%s); reconnecting (%d/3)', error, consecutive_drops)
                    if activity.speaking:
                        activity = VoiceActivity()
                        with contextlib.suppress(Exception):
                            await self.event('human-speaking', phase_id, seatId=seat, speaking=False)
                    await asyncio.sleep(STT_RECONNECT_DELAY_SECONDS)
        except asyncio.CancelledError:
            raise
        except Exception:
            LOG.exception('A microphone transcription stream failed')
            await self.controller.send({'type': 'failure', 'code': self.code, 'channel': self.channel, 'gameId': self.game_id})
        finally:
            await stream.aclose()
            if lease and lease.get('reservation'):
                with contextlib.suppress(Exception):
                    await self.settle(lease['reservation']['reservationId'], lease['maximumMicros'], undispatched=not dispatched)
            with contextlib.suppress(Exception):
                await self.event('human-speaking', phase_id, seatId=seat, speaking=False)

    async def cancel(self, utterance_id=None):
        if utterance_id and self.gate.active_id != utterance_id:
            return
        self.watermark.cancel(self.gate.active_id, self.source.queued_duration)
        self.gate.cancel()
        self.source.clear_queue()
        task = self.speech_task
        self.speech_task = None
        if task and task is not asyncio.current_task():
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task

    async def speak(self, message):
        utterance_id = message['utteranceId']
        self.gate.begin(utterance_id)
        self.watermark.begin(utterance_id)
        phase_id = message['phaseId']
        text, alignment = message['text'], []
        sent_samples = 0
        started = False
        finished = False
        socket = None
        dispatched = False
        progress_at = 0
        previous_prefix = ''
        try:
            if self.closed or phase_id != self.phase_id:
                return
            if self.start_task:
                await self.start_task
            for attempt in range(2):
                socket = await self.tts.acquire(message['voiceId'])
                if not self.gate.accepts(utterance_id) or self.closed or phase_id != self.phase_id:
                    return
                dispatched = True
                # Each socket carries one line. A space initializes the stream and
                # the empty string ends input so ElevenLabs sends the final marker.
                try:
                    await socket.send(json.dumps({'text': ' '}))
                    await socket.send(json.dumps({'text': text + ' '}))
                    await socket.send(json.dumps({'text': ''}))
                    retry_fresh = False
                    while self.gate.accepts(utterance_id):
                        # LiveKit capture_frame applies backpressure at playback speed.
                        # Time only the provider wait, never the duration of the line.
                        raw = await asyncio.wait_for(socket.recv(), TTS_RECEIVE_TIMEOUT_SECONDS)
                        event = json.loads(raw)
                        if event.get('error') or event.get('message_type') == 'error':
                            detail = event.get('message') or event.get('error') or event.get('message_type')
                            code = event.get('code')
                            summary = f'{detail} (code={code})' if code is not None else str(detail)
                            if attempt == 0 and not started and self.gate.accepts(utterance_id) and not self.closed and phase_id == self.phase_id:
                                LOG.warning('ElevenLabs rejected speech before playback (%s); retrying on a fresh connection', summary)
                                retry_fresh = True
                                break
                            raise RuntimeError(f'ElevenLabs rejected the speech request: {summary}')
                        chunk_start = sent_samples / 24000
                        marks = event.get('alignment') or event.get('normalizedAlignment') or event.get('normalized_alignment') or {}
                        for character, start, duration in zip(marks.get('chars', []), marks.get('charStartTimesMs', marks.get('char_start_times_ms', [])),
                                                               marks.get('charDurationsMs', marks.get('char_durations_ms', []))):
                            alignment.append((chunk_start + (start + duration) / 1000, character))
                        if event.get('audio'):
                            pcm = base64.b64decode(event['audio'])
                            if len(pcm) % 2:
                                raise RuntimeError('Invalid PCM frame')
                            # Small frames keep the output cancellation queue bounded to 100ms.
                            for index in range(0, len(pcm), 960):
                                if not self.gate.accepts(utterance_id):
                                    break
                                data = pcm[index:index + 960]
                                await self.source.capture_frame(rtc.AudioFrame(data, 24000, 1, len(data) // 2))
                                sent_samples += len(data) // 2
                                self.watermark.sent(utterance_id, len(data) // 2)
                                if not started:
                                    started = True
                                    await self.event('playback-started', phase_id, seatId=message['seatId'], utteranceId=utterance_id)
                                stamp = time.monotonic()
                                if stamp - progress_at >= 0.25 and self.gate.accepts(utterance_id):
                                    progress_at = stamp
                                    prefix = completed_text(text, self.watermark.played(utterance_id, self.source.queued_duration), alignment)
                                    if prefix and prefix != previous_prefix:
                                        previous_prefix = prefix
                                        await self.event('playback-progress', phase_id, seatId=message['seatId'], utteranceId=utterance_id, text=prefix)
                        if event.get('is_final') or event.get('isFinal'):
                            await self.source.wait_for_playout()
                            finished = started and self.gate.accepts(utterance_id)
                            break
                    if not retry_fresh:
                        break
                except websockets.exceptions.ConnectionClosed:
                    if attempt == 0 and not started and self.gate.accepts(utterance_id) and not self.closed and phase_id == self.phase_id:
                        LOG.warning('ElevenLabs TTS connection closed before playback; retrying on a fresh connection')
                    else:
                        raise
                await self.tts.release(message['voiceId'], broken=True)
                socket = None
                await self.tts.drain_idle()
                sibling_rooms = getattr(self.controller, 'rooms', None)
                if isinstance(sibling_rooms, dict):
                    for (room_code, _), existing in list(sibling_rooms.items()):
                        if room_code == self.code and existing is not self:
                            await existing.tts.drain_idle()
                await asyncio.sleep(TTS_RETRY_DELAY_SECONDS)
                if not self.gate.accepts(utterance_id) or self.closed or phase_id != self.phase_id:
                    return
        except asyncio.CancelledError:
            raise
        except Exception:
            LOG.exception('Agent speech failed')
        finally:
            played = self.watermark.played(utterance_id, self.source.queued_duration)
            self.source.clear_queue()
            if socket is not None:
                # An ended single-stream socket cannot return to the warm pool.
                await self.tts.release(message['voiceId'], broken=True)
            with contextlib.suppress(Exception):
                await self.settle(message['reservationId'], message['maximumMicros'], finished, undispatched=not dispatched)
                committed = text if finished else completed_text(text, played, alignment)
                await self.event('playback-ended', phase_id, seatId=message['seatId'], utteranceId=utterance_id, text=committed)
                if dispatched and not finished and self.gate.accepts(utterance_id):
                    await self.controller.send({'type': 'failure', 'code': self.code, 'channel': self.channel, 'gameId': self.game_id})

    async def close(self):
        if self.closed:
            return
        self.closed = True
        if self.lease_task and self.lease_task is not asyncio.current_task():
            self.lease_task.cancel()
        await self.cancel()
        for task in self.streams.values():
            task.cancel()
        await asyncio.gather(*list(self.streams.values()), return_exceptions=True)
        self.streams.clear()
        if self.start_task and not self.start_task.done():
            self.start_task.cancel()
            await asyncio.gather(self.start_task, return_exceptions=True)
        for task in self.warm_tasks:
            task.cancel()
        await asyncio.gather(*list(self.warm_tasks), return_exceptions=True)
        await self.tts.close()
        await self.room.disconnect()
        await self.source.aclose()


async def main():
    url, secret = os.environ.get('ROOM_WORKER_WS_URL'), os.environ.get('VOICE_WORKER_SECRET')
    if not url or not secret or not os.environ.get('ELEVENLABS_API_KEY'):
        raise SystemExit('Set ROOM_WORKER_WS_URL, VOICE_WORKER_SECRET and ELEVENLABS_API_KEY.')
    while True:
        controller = None
        try:
            async with websockets.connect(url, max_size=1_048_576, ping_interval=15, ping_timeout=10) as socket:
                controller = Controller(socket)
                await controller.send({'type': 'auth', 'secret': secret, 'channels': True})
                await controller.run()
        except Exception:
            LOG.warning('Coordinator connection unavailable; audio is stopped while reconnecting.')
        finally:
            if controller:
                await controller.close()
        await asyncio.sleep(3)


if __name__ == '__main__':
    logging.basicConfig(level=logging.INFO)
    asyncio.run(main())
