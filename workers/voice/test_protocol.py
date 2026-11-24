import unittest
from protocol import PlaybackWatermark, SpeechGate, VoiceActivity, completed_text


class ProtocolTests(unittest.TestCase):
    def test_cancelled_audio_cannot_resume(self):
        gate = SpeechGate()
        gate.begin('old')
        gate.cancel()
        self.assertFalse(gate.accepts('old'))
        gate.begin('new')
        self.assertFalse(gate.accepts('old'))
        self.assertTrue(gate.accepts('new'))

    def test_human_tracks_have_independent_voice_activity(self):
        alice, bob = VoiceActivity(2, 2), VoiceActivity(2, 2)
        alice.push(True)
        self.assertTrue(alice.push(True))
        bob.push(True)
        self.assertTrue(bob.push(True))
        alice.push(False)
        self.assertFalse(alice.push(False))
        self.assertTrue(bob.speaking)

    def test_only_played_characters_enter_public_record(self):
        marks = [(0.1, 'I'), (0.2, ' '), (0.3, 'a'), (0.4, 'm')]
        self.assertEqual(completed_text('I am mafia', 0.2, marks), 'I')
        self.assertEqual(completed_text('secret generated content', 5, []), '')

    def test_overlapping_interruptions_cannot_inflate_the_played_prefix(self):
        watermark = PlaybackWatermark()
        watermark.begin('first')
        watermark.sent('first', 24000)
        watermark.cancel('first', 0.1)
        watermark.cancel('first', 0)
        self.assertAlmostEqual(watermark.played('first', 0), 0.9)
        watermark.sent('first', 2400)
        self.assertAlmostEqual(watermark.played('first', 0), 0.9)
        watermark.begin('next')
        watermark.cancel('first', 0)
        self.assertIsNone(watermark.stopped_seconds)
        self.assertEqual(watermark.played('first', 0), 0)

    def test_alignment_cannot_skip_an_unplayed_character_or_substitute_new_words(self):
        self.assertEqual(completed_text('ABC', 0.2, [(0.1, 'A'), (0.4, 'B'), (0.1, 'C')]), 'A')
        self.assertEqual(completed_text('I am uncertain.', 10, [(0.1, 'I'), (0.2, ' '), (0.3, 'k')]), 'I')


if __name__ == '__main__':
    unittest.main()
