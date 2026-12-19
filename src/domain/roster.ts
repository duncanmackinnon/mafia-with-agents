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

const AGENT_FIRST_NAMES = {
  female: [
    'Ada', 'Alice', 'Audrey', 'Camille', 'Clara', 'Chloe', 'Diana', 'Elena', 'Eva',
    'Fiona', 'Freya', 'Grace', 'Hannah', 'Hazel', 'Iris', 'Isabel', 'Julia', 'Kate',
    'Lauren', 'Leah', 'Lydia', 'Maeve', 'Maya', 'Mina', 'Molly', 'Naomi', 'Nora',
    'Olivia', 'Phoebe', 'Rachel', 'Ruby', 'Simone', 'Sophie', 'Tessa', 'Vera', 'Zoe',
  ],
  male: [
    'Adrian', 'Arthur', 'Caleb', 'Colin', 'Daniel', 'David', 'Dean', 'Dorian', 'Elliot',
    'Emmett', 'Ethan', 'Felix', 'Gabriel', 'Gideon', 'Grant', 'Henry', 'Isaac', 'Jonah',
    'Julian', 'Leo', 'Liam', 'Lucas', 'Malcolm', 'Marcus', 'Miles', 'Nathan', 'Nolan',
    'Oliver', 'Oscar', 'Owen', 'Peter', 'Roman', 'Samuel', 'Simon', 'Victor', 'Wesley',
  ],
  neutral: [
    'Arden', 'Blair', 'Cameron', 'Casey', 'Devon', 'Drew', 'Ellis', 'Finley',
    'Harper', 'Jamie', 'Jordan', 'Jules', 'Kendall', 'Kit', 'Morgan', 'Parker',
    'Peyton', 'Quinn', 'Remy', 'Riley', 'Robin', 'Sage', 'Shiloh', 'Taylor',
  ],
} as const

const AGENT_SURNAMES = [
  'Alvarez', 'Barker', 'Bell', 'Bennett', 'Bishop', 'Blake', 'Boyd', 'Brooks', 'Carter',
  'Clarke', 'Cole', 'Cooper', 'Crane', 'Cross', 'Dalton', 'Doyle', 'Fields', 'Finch',
  'Foster', 'Frost', 'Gomez', 'Hale', 'Hart', 'Hayes', 'Keller', 'Kerr', 'Kim', 'Lane',
  'Locke', 'Madden', 'Marlowe', 'Monroe', 'Nash', 'North', 'Palmer', 'Patel', 'Pierce',
  'Porter', 'Price', 'Reed', 'Reese', 'Santos', 'Shaw', 'Slate', 'Stone', 'Sutton',
  'Turner', 'Vance', 'Vega', 'Walker', 'Walsh', 'Ward', 'Warren', 'Wells',
] as const

export function seedFromText(value: string): number {
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return (hash % 2147483646) + 1
}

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

/** Assigns unique randomized NPC names while preserving stable seat IDs, voices, and colors. */
export function assignSeededAgentNames(
  personas: Persona[],
  seed: number,
  excludedNames: readonly string[] = [],
): Persona[] {
  const firstDecks = {
    female: shuffled(AGENT_FIRST_NAMES.female, seed + 6011),
    male: shuffled(AGENT_FIRST_NAMES.male, seed + 7013),
    neutral: shuffled(AGENT_FIRST_NAMES.neutral, seed + 8017),
  }
  const surnameDeck = shuffled(AGENT_SURNAMES, seed + 9029)
  const positions = { female: 0, male: 0, neutral: 0 }
  let surnamePos = 0

  const blockedFull = new Set(excludedNames.map((name) => name.trim().toLowerCase()).filter(Boolean))
  const blockedFirst = new Set(excludedNames.map((name) => name.trim().toLowerCase().split(/\s+/)[0]).filter(Boolean))
  const usedFirst = new Set<string>()
  const usedLast = new Set<string>()

  const pickFirst = (category: keyof typeof firstDecks) => {
    const deck = firstDecks[category]
    for (let tries = 0; tries < deck.length; tries += 1) {
      const candidate = deck[positions[category] % deck.length]
      positions[category] += 1
      const lower = candidate.toLowerCase()
      if (!usedFirst.has(lower) && !blockedFirst.has(lower)) {
        usedFirst.add(lower)
        return candidate
      }
    }
    const fallback = deck[positions[category] % deck.length]
    positions[category] += 1
    usedFirst.add(fallback.toLowerCase())
    return fallback
  }

  const pickLast = (firstName: string) => {
    for (let tries = 0; tries < surnameDeck.length; tries += 1) {
      const candidate = surnameDeck[surnamePos % surnameDeck.length]
      surnamePos += 1
      const lowerLast = candidate.toLowerCase()
      const lowerFull = `${firstName} ${candidate}`.toLowerCase()
      if (!usedLast.has(lowerLast) && !blockedFull.has(lowerFull)) {
        usedLast.add(lowerLast)
        return candidate
      }
    }
    const fallback = surnameDeck[surnamePos % surnameDeck.length]
    surnamePos += 1
    return fallback
  }

  return personas.map((persona) => {
    const hint = persona.voice.browserHint.toLowerCase()
    const category = hint.includes('female') ? 'female' : hint.includes('male') ? 'male' : 'neutral'
    const first = pickFirst(category)
    const last = pickLast(first)
    const name = `${first} ${last}`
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
  doctor: 'Each night, protect one living player (including yourself), never the same player two nights in a row. A correct read prevents the Mafia kill.',
  villager: 'You have no night power. Listen for contradictions, track alliances, and vote every Mafia member out.',
} as const
