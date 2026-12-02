import { RoomExperience } from './components/RoomExperience'
import { useRoomClient } from './services/roomClient'
import { useRoomAudio } from './services/roomAudio'

export function App() {
  const client = useRoomClient()
  const voice = useRoomAudio(client.snapshot, client.connection === 'connected')
  return <RoomExperience
    snapshot={client.snapshot}
    connection={client.connection}
    pending={client.pending}
    error={client.error}
    audio={voice.audio}
    localRoom={client.localRoom}
    inviteCode={new URLSearchParams(location.search).get('room') || ''}
    onCreate={client.create}
    onJoin={client.join}
    onCommand={client.command}
    onLeave={async () => { await voice.disconnect(); await client.leave() }}
    onConnectAudio={voice.connect}
    onMicrophoneToggle={voice.toggleMicrophone}
    onPlaybackChange={voice.setPlayback}
    onPushToTalkChange={voice.setPushToTalk}
    onPushToTalk={voice.setMicrophone}
    onMicrophoneChange={voice.changeMicrophone}
  />
}
