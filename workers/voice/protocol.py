"""Pure media state helpers, deliberately independent of game secrets/providers."""
from array import array
from dataclasses import dataclass
import math
import sys


def frame_rms(pcm: bytes) -> float:
    """Return root-mean-square amplitude of a 16-bit signed little-endian PCM frame."""
    if len(pcm) < 2:
        return 0.0
    samples = array('h')
    samples.frombytes(pcm[:len(pcm) - (len(pcm) % 2)])
    if sys.byteorder != 'little':
        samples.byteswap()
    if not samples:
        return 0.0
    return math.sqrt(sum(sample * sample for sample in samples) / len(samples))


@dataclass
class SpeechGate:
    active_id: str | None = None
    cancelled: bool = False

    def begin(self, utterance_id: str):
        self.active_id, self.cancelled = utterance_id, False

    def cancel(self):
        self.cancelled = True

    def accepts(self, utterance_id: str) -> bool:
        return self.active_id == utterance_id and not self.cancelled


@dataclass
class PlaybackWatermark:
    """Freeze the first interruption before clearing the shared audio queue."""
    utterance_id: str | None = None
    sent_samples: int = 0
    stopped_seconds: float | None = None

    def begin(self, utterance_id):
        self.utterance_id, self.sent_samples, self.stopped_seconds = utterance_id, 0, None

    def sent(self, utterance_id, samples):
        if self.utterance_id == utterance_id and self.stopped_seconds is None:
            self.sent_samples += samples

    def played(self, utterance_id, queued_seconds):
        if utterance_id != self.utterance_id:
            return 0.0
        return self.stopped_seconds if self.stopped_seconds is not None else max(0, self.sent_samples / 24000 - queued_seconds)

    def cancel(self, utterance_id, queued_seconds):
        if utterance_id == self.utterance_id and self.stopped_seconds is None:
            self.stopped_seconds = self.played(utterance_id, queued_seconds)


class VoiceActivity:
    """Debounce a frame-level speech classifier; preserve overlapping identities."""
    def __init__(self, start_frames=5, end_frames=12):
        self.start_frames, self.end_frames = start_frames, end_frames
        self.voiced = self.quiet = 0
        self.speaking = False

    def push(self, speech: bool) -> bool | None:
        self.voiced = self.voiced + 1 if speech else 0
        self.quiet = 0 if speech else self.quiet + 1
        if not self.speaking and self.voiced >= self.start_frames:
            self.speaking = True
            return True
        if self.speaking and self.quiet >= self.end_frames:
            self.speaking = False
            return False
        return None


def completed_text(text: str, played_seconds: float, alignment: list[tuple[float, str]]) -> str:
    """Only aligned characters confirmed before the worker playback watermark."""
    if not alignment:
        return ''
    characters = []
    for ended_at, character in alignment:
        if ended_at > played_seconds:
            break
        characters.append(character)
    aligned = ''.join(characters).lstrip()
    # Provider normalization must not turn unspoken or substituted words into evidence.
    prefix = 0
    for expected, actual in zip(text, aligned):
        if expected != actual:
            break
        prefix += 1
    return text[:prefix].rstrip()
