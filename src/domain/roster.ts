import type { Persona, PlayerCount } from './types.js'

export const ALL_PERSONAS: Persona[] = [
  {
    id: 'mara',
    name: 'Mara Voss',
    monogram: 'MV',
    title: 'The Prosecutor',
    color: '#d7644b',
    bio: 'Direct, exacting, and allergic to convenient stories.',
    temperament: 'Assertive and evidence-led. Presses contradictions without raising her voice.',
    negotiationStyle: 'Anchors the room with a concrete accusation, then forces others to take a position.',
    signature: 'A clean theory beats a cloud of maybes.',
    voice: {
      voiceId: '',
      voiceName: 'Awaiting ElevenLabs voice',
      browserHint: 'female',
    },
  },
  {
    id: 'theo',
    name: 'Theo Vale',
    monogram: 'TV',
    title: 'The Analyst',
    color: '#8aa7a0',
    bio: 'Quietly catalogs every vote, hedge, and change of heart.',
    temperament: 'Measured and skeptical. Prefers timelines and probability to instinct.',
    negotiationStyle: 'Summarizes the strongest competing worlds and asks which one explains more facts.',
    signature: 'The sequence matters more than the volume.',
    voice: {
      voiceId: '',
      voiceName: 'Awaiting ElevenLabs voice',
      browserHint: 'male',
    },
  },
  {
    id: 'june',
    name: 'June Holloway',
    monogram: 'JH',
    title: 'The Confidante',
    color: '#d6a95f',
    bio: 'Reads the room first and the evidence second—usually to good effect.',
    temperament: 'Warm but perceptive. Notices who is isolated, performative, or unusually certain.',
    negotiationStyle: 'Builds trust through questions, then reframes emotional tells as testable claims.',
    signature: 'People reveal themselves in what they rush past.',
    voice: {
      voiceId: '',
      voiceName: 'Awaiting ElevenLabs voice',
      browserHint: 'female',
    },
  },
  {
    id: 'elias',
    name: 'Elias Reed',
    monogram: 'ER',
    title: 'The Mediator',
    color: '#9d8ec1',
    bio: 'A patient coalition-builder who makes every vote feel reasonable.',
    temperament: 'Calm and diplomatic. Suspicious of dogpiles and premature certainty.',
    negotiationStyle: 'Finds common ground between rivals and proposes a narrow, defensible next step.',
    signature: 'Agreement is useful only when it survives a question.',
    voice: {
      voiceId: '',
      voiceName: 'Awaiting ElevenLabs voice',
      browserHint: 'male',
    },
  },
  {
    id: 'rook',
    name: 'Rook Mercer',
    monogram: 'RM',
    title: 'The Gambler',
    color: '#79a7c7',
    bio: 'Provocative, funny, and much more deliberate than he pretends.',
    temperament: 'Restless and risk-tolerant. Uses pressure tests and strategic feints.',
    negotiationStyle: 'Floats a bold theory to provoke reactions, then watches who overcommits.',
    signature: 'A bad idea can still expose a good liar.',
    voice: {
      voiceId: '',
      voiceName: 'Awaiting ElevenLabs voice',
      browserHint: 'male',
    },
  },
  {
    id: 'cora',
    name: 'Cora Flint',
    monogram: 'CF',
    title: 'The Skeptic',
    color: '#c78291',
    bio: 'Treats every neat story as an invitation to find the missing piece.',
    temperament: 'Patient and hard to impress. Separates confidence from credibility.',
    negotiationStyle: 'Tests the room’s favorite theory with one inconvenient alternative.',
    signature: 'A popular answer can still be the easy answer.',
    voice: {
      voiceId: '',
      voiceName: 'Awaiting ElevenLabs voice',
      browserHint: 'female',
    },
  },
  {
    id: 'dax',
    name: 'Dax Rowan',
    monogram: 'DR',
    title: 'The Instigator',
    color: '#bd7658',
    bio: 'Keeps quiet rooms moving by asking the question nobody wants first.',
    temperament: 'Bold and socially alert. Comfortable creating useful friction.',
    negotiationStyle: 'Challenges safe consensus, then compares who explains and who deflects.',
    signature: 'Pressure is information when you know why you applied it.',
    voice: {
      voiceId: '',
      voiceName: 'Awaiting ElevenLabs voice',
      browserHint: 'male',
    },
  },
  {
    id: 'nadia',
    name: 'Nadia Wren',
    monogram: 'NW',
    title: 'The Survivor',
    color: '#79a88f',
    bio: 'Tracks shifting alliances and always knows where the next vote could land.',
    temperament: 'Pragmatic and adaptable. Values a workable coalition over a perfect speech.',
    negotiationStyle: 'Offers conditional support and makes allies state what would change their minds.',
    signature: 'A vote without an escape route is just a trap.',
    voice: {
      voiceId: '',
      voiceName: 'Awaiting ElevenLabs voice',
      browserHint: 'female',
    },
  },
  {
    id: 'silas',
    name: 'Silas Grey',
    monogram: 'SG',
    title: 'The Contrarian',
    color: '#8c99c5',
    bio: 'Looks for the world the table dismissed too quickly.',
    temperament: 'Independent and precise. Resists momentum until the case survives scrutiny.',
    negotiationStyle: 'Reconstructs the minority position and asks the majority to disprove it.',
    signature: 'Consensus is a clue, not a conclusion.',
    voice: {
      voiceId: '',
      voiceName: 'Awaiting ElevenLabs voice',
      browserHint: 'male',
    },
  },
  {
    id: 'avery',
    name: 'Avery Quinn',
    monogram: 'AQ',
    title: 'The Observer',
    color: '#b79a73',
    bio: 'Speaks sparingly, then notices the detail everyone else normalized.',
    temperament: 'Reserved and attentive. Weighs omissions as carefully as statements.',
    negotiationStyle: 'Returns the room to one overlooked exchange and asks for a direct explanation.',
    signature: 'What went unanswered usually matters.',
    voice: {
      voiceId: '',
      voiceName: 'Awaiting ElevenLabs voice',
      browserHint: 'neutral',
    },
  },
  {
    id: 'lena',
    name: 'Lena Moss',
    monogram: 'LM',
    title: 'The Listener',
    color: '#c38a70',
    bio: 'Lets people finish, remembers their exact framing, and circles back later.',
    temperament: 'Empathetic but unsentimental. Notices when tone and incentives stop matching.',
    negotiationStyle: 'Reflects a claim in neutral language, then asks the speaker to own its consequence.',
    signature: 'I heard the words. I am checking the reason.',
    voice: {
      voiceId: '',
      voiceName: 'Awaiting ElevenLabs voice',
      browserHint: 'female',
    },
  },
]

/** The original quick-game cast remains the default for engine callers and tests. */
export const DEFAULT_PERSONAS: Persona[] = ALL_PERSONAS.slice(0, 5)

export function personasForPlayerCount(playerCount: PlayerCount) {
  return ALL_PERSONAS.slice(0, playerCount - 1)
}

const AGENT_NAMES = {
  female: [
    'Ada Marlowe',
    'Iris Bell',
    'Clara Wynn',
    'Mina Cross',
    'Elena Pike',
    'Tessa Ward',
    'Lena Hart',
    'Vera Frost',
    'Nadia Shaw',
    'Celia North',
    'Maeve Stone',
    'Phoebe Crane',
    'Diana Locke',
    'Sylvie Brooks',
    'Naomi Blake',
    'Freya Mercer',
  ],
  male: [
    'Felix Ward',
    'Owen Slate',
    'Adrian Cross',
    'Miles Rowan',
    'Julian Pike',
    'Caleb North',
    'Silas Hart',
    'Dorian Bell',
    'Nolan Frost',
    'Emmett Shaw',
    'Theo Crane',
    'Jonah Locke',
    'Marcus Brooks',
    'Elliot Blake',
    'Gideon Stone',
    'Oscar Wynn',
  ],
  neutral: [
    'Avery Quinn',
    'Rowan Ellis',
    'Sage Monroe',
    'Arden Gray',
    'Riley James',
    'Jordan Lane',
    'Morgan Reese',
    'Casey Blair',
    'Robin Drew',
    'Jamie Wells',
    'Remy Clarke',
    'Kit Morgan',
    'Cameron Vale',
    'Taylor Reid',
    'Devon Hayes',
    'Shiloh Dean',
  ],
} as const

function seeded(seed: number) {
  let value = Math.abs(Math.trunc(seed)) % 2147483647
  if (value === 0) value = 2147483646
  return () => {
    value = (value * 16807) % 2147483647
    return (value - 1) / 2147483646
  }
}

function shuffled<T>(items: readonly T[], seed: number) {
  const result = [...items]
  const random = seeded(seed)
  for (let index = result.length - 1; index > 0; index -= 1) {
    const target = Math.floor(random() * (index + 1))
    ;[result[index], result[target]] = [result[target], result[index]]
  }
  return result
}

function monogramFor(name: string) {
  return name
    .split(/\s+/)
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()
}

/** Rotates public NPC names while preserving stable seat IDs, voices, and colors. */
export function assignSeededAgentNames(personas: Persona[], seed: number): Persona[] {
  const decks = {
    female: shuffled(AGENT_NAMES.female, seed + 6011),
    male: shuffled(AGENT_NAMES.male, seed + 7013),
    neutral: shuffled(AGENT_NAMES.neutral, seed + 8017),
  }
  const positions = { female: 0, male: 0, neutral: 0 }

  return personas.map((persona) => {
    const hint = persona.voice.browserHint.toLowerCase()
    const category = hint.includes('female') ? 'female' : hint.includes('male') ? 'male' : 'neutral'
    const position = positions[category]
    positions[category] += 1
    const deck = decks[category]
    const baseName = deck[position % deck.length]
    const cycle = Math.floor(position / deck.length)
    const name = cycle ? `${baseName} ${cycle + 1}` : baseName
    return { ...persona, name, monogram: monogramFor(name) }
  })
}

export const ROLE_LABELS = {
  mafia: 'Mafia',
  sheriff: 'Sheriff',
  doctor: 'Doctor',
  villager: 'Villager',
} as const

export const ROLE_BRIEFS = {
  mafia: 'Blend in by day. At night, choose a townsperson to silence. You win when the Mafia controls the vote.',
  sheriff: 'Each night, investigate one player. You learn whether they are Mafia—but revealing that truth can make you a target.',
  doctor: 'Each night, protect one living player. A correct read prevents the Mafia kill.',
  villager: 'You have no night power. Listen for contradictions, track alliances, and vote every Mafia member out.',
} as const
