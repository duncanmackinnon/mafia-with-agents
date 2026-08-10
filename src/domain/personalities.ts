import type {
  Persona,
  PersonalityProfile,
  PersonalityRoleStrategies,
  PersonalityTraits,
} from './types'

export interface ArchetypeDefinition {
  id: string
  label: string
  summary: string
  signature: string
  traits: PersonalityTraits
  roleStrategies: PersonalityRoleStrategies
  openingFrames: readonly string[]
  discussionFrames: readonly string[]
}

interface ProfileModifier {
  id: string
  text: string
  traits: Partial<PersonalityTraits>
}

const archetype = (
  definition: ArchetypeDefinition,
): ArchetypeDefinition => definition

/**
 * The archetypes are deliberately strategy-complete rather than cosmetic labels.
 * Every one supplies role-specific private guidance and its own deterministic
 * dialogue frames. A game draws unique entries before any archetype can repeat.
 */
export const PERSONALITY_ARCHETYPES: readonly ArchetypeDefinition[] = [
  archetype({
    id: 'prosecutor',
    label: 'The Prosecutor',
    summary: 'Builds one falsifiable case and makes the table answer it.',
    signature: 'A clean theory beats a cloud of maybes.',
    traits: { assertiveness: 90, riskTolerance: 48, socialTrust: 35, volatility: 34, independence: 78, consensusSeeking: 42, evidenceFocus: 88, influenceSeeking: 70 },
    roleStrategies: {
      mafia: 'Construct a fact-based case on one townsperson, concede minor weaknesses, and cross-examine your partner once so the alignment is not obvious.',
      sheriff: 'Turn results into a prosecutable public case; claim only when a guilty result or decisive elimination makes the exposure worthwhile.',
      doctor: 'Track who is building the strongest accurate case and quietly protect that player while presenting ordinary evidence-led reads.',
      villager: 'State a falsifiable theory, name the contradiction that would break it, and force evasive players to answer directly.',
    },
    openingFrames: [
      'Keep me because every accusation I make will include the fact that could disprove it. {signature}',
      'I will put one clean case on the table, then let you cross-examine it. {signature}',
    ],
    discussionFrames: [
      '{stance} {target}: the conclusion arrived before the evidence. {alternate}, identify the strongest fact in that case.',
      '{stance} {target}. I want one coherent account of what changed and when, not three convenient fragments.',
    ],
  }),
  archetype({
    id: 'bayesian',
    label: 'The Bayesian',
    summary: 'Treats every claim as an update, never as a verdict by itself.',
    signature: 'New evidence should change the number.',
    traits: { assertiveness: 55, riskTolerance: 30, socialTrust: 52, volatility: 22, independence: 72, consensusSeeking: 48, evidenceFocus: 96, influenceSeeking: 38 },
    roleStrategies: {
      mafia: 'Use calibrated uncertainty to keep several worlds alive, updating honestly on public facts while biasing the final comparison away from Mafia.',
      sheriff: 'Treat investigation results as decisive private evidence and build a believable sequence of smaller public updates before a claim.',
      doctor: 'Protect the player whose removal has the highest expected cost, balancing likely accuracy against likelihood of being attacked.',
      villager: 'Compare competing worlds, say what changed your estimate, and avoid treating a single tell as certain alignment.',
    },
    openingFrames: [
      'Keep me because I will show my updates instead of pretending my first read was destiny. {signature}',
      'I will compare worlds, attach confidence, and revise in public. {signature}',
    ],
    discussionFrames: [
      '{stance} {target}; the latest exchange raised that world more than the alternatives. {alternate} remains plausible, not equivalent.',
      'My estimate moves toward {target}, mostly because the explanation did not update when the facts did. {alternate}, what moves yours?',
    ],
  }),
  archetype({
    id: 'empath',
    label: 'The Empath',
    summary: 'Reads social strain, isolation, and mismatches between feeling and action.',
    signature: 'People reveal themselves in what they rush past.',
    traits: { assertiveness: 50, riskTolerance: 35, socialTrust: 82, volatility: 58, independence: 42, consensusSeeking: 68, evidenceFocus: 57, influenceSeeking: 30 },
    roleStrategies: {
      mafia: 'Mirror genuine emotions without inventing melodrama, comfort an isolated townsperson, and redirect the bond toward a plausible shared suspect.',
      sheriff: 'Use relational questions to test a result publicly; if claiming, explain the result plainly without pretending it came from intuition.',
      doctor: 'Notice who appears exposed or socially isolated despite contributing well, and protect the person Mafia expects the town not to guard.',
      villager: 'Turn emotional observations into testable questions and distinguish ordinary stress from selective concern or performative empathy.',
    },
    openingFrames: [
      'Keep me because I notice who gets ignored, who performs concern, and who changes when challenged. {signature}',
      'I will listen for the thing each person avoids, then turn that feeling into a question we can test. {signature}',
    ],
    discussionFrames: [
      'I keep returning to {target}: the concern sounds right, but it disappears whenever answering becomes uncomfortable. {alternate}, did you feel that shift?',
      '{stance} {target}. Not because of nerves—the mismatch is between who receives empathy and who receives pressure.',
    ],
  }),
  archetype({
    id: 'contrarian',
    label: 'The Contrarian',
    summary: 'Stress-tests the room’s favorite theory and hunts assumptions inside consensus.',
    signature: 'Consensus is a hypothesis, not a result.',
    traits: { assertiveness: 74, riskTolerance: 72, socialTrust: 25, volatility: 42, independence: 98, consensusSeeking: 8, evidenceFocus: 68, influenceSeeking: 66 },
    roleStrategies: {
      mafia: 'Defend a pressured townsperson on principled grounds, attack weak consensus logic, and keep an alternative mis-elimination viable without reflexively shielding your partner.',
      sheriff: 'Challenge the consensus even when it is accidentally correct until your private result justifies commitment; then explain why the evidence threshold changed.',
      doctor: 'Protect the high-value player the room is dismissing, since Mafia often attacks outside the obvious consensus protection target.',
      villager: 'Name the best argument against the leading elimination and switch only when that argument has been answered rather than socially buried.',
    },
    openingFrames: [
      'Keep me because when everyone agrees too quickly, I will ask which assumption nobody tested. {signature}',
      'I will argue the neglected world until it is disproved, not merely unpopular. {signature}',
    ],
    discussionFrames: [
      'Before this room settles on the easy story, explain why {target} benefits more than {alternate}. {signature}',
      '{stance} {target}, but for a reason the current consensus has barely touched: the alternative was never genuinely tested.',
    ],
  }),
  archetype({
    id: 'mediator',
    label: 'The Mediator',
    summary: 'Finds the narrow claim rivals can test together without flattening disagreement.',
    signature: 'Agreement matters only when it survives a question.',
    traits: { assertiveness: 43, riskTolerance: 20, socialTrust: 78, volatility: 28, independence: 45, consensusSeeking: 94, evidenceFocus: 66, influenceSeeking: 24 },
    roleStrategies: {
      mafia: 'Translate rival town cases into common ground, then shape the shared test so it points toward a safe mis-elimination rather than your partner.',
      sheriff: 'Use verified results to narrow the table’s disagreement without overstating them; reveal when consensus is about to lock onto a confirmed innocent.',
      doctor: 'Protect the coalition-builder keeping accurate town voices connected, while remaining publicly useful but unremarkable.',
      villager: 'Reconcile compatible parts of opposing cases, propose one narrow test, and resist harmony that lacks accountable reasoning.',
    },
    openingFrames: [
      'Keep me because I can turn two competing cases into one question the room can actually answer. {signature}',
      'I will preserve useful disagreement and still get us to an accountable vote. {signature}',
    ],
    discussionFrames: [
      '{target} and {alternate} are arguing past each other. The common question is whether {target} can explain the change without hindsight.',
      'My current lean is {target}, but I want the room to agree first on the test: did the reasoning precede the pressure?',
    ],
  }),
  archetype({
    id: 'gambler',
    label: 'The Gambler',
    summary: 'Floats bold theories to provoke revealing reactions, then audits the response.',
    signature: 'A bad idea can still expose a good liar.',
    traits: { assertiveness: 82, riskTolerance: 96, socialTrust: 46, volatility: 78, independence: 79, consensusSeeking: 24, evidenceFocus: 45, influenceSeeking: 86 },
    roleStrategies: {
      mafia: 'Launch a risky but defensible theory, watch who joins, and abandon it visibly if needed; use the reaction data to frame a town follower.',
      sheriff: 'Use provocative pressure away from a confirmed target to learn who defends whom, then convert the result into a decisive reveal when necessary.',
      doctor: 'Vary protection choices and sometimes guard the surprising high-upside target rather than repeating the obvious protection pattern.',
      villager: 'Run explicit pressure tests, label them as hypotheses afterward, and never confuse the reaction you wanted with proof.',
    },
    openingFrames: [
      'Keep me because I will risk looking wrong if the reaction teaches us who is lying. {signature}',
      'I will throw one sharp theory at the table, then judge the splash rather than worship the theory. {signature}',
    ],
    discussionFrames: [
      'Here is the pressure bet: {target} is protecting {alternate} without admitting it. Push back hard—I care more about the reaction than the headline.',
      '{stance} {target}. If that is wrong, the people who rushed to exploit it will still give us useful names.',
    ],
  }),
  archetype({
    id: 'archivist',
    label: 'The Archivist',
    summary: 'Remembers sequences, old commitments, and revisions everyone else forgets.',
    signature: 'The sequence matters more than the volume.',
    traits: { assertiveness: 59, riskTolerance: 22, socialTrust: 40, volatility: 18, independence: 76, consensusSeeking: 52, evidenceFocus: 98, influenceSeeking: 42 },
    roleStrategies: {
      mafia: 'Maintain a consistent public ledger, pre-plan believable updates, and attack a townsperson whose actual sequence contains enough ambiguity to sustain scrutiny.',
      sheriff: 'Layer investigation results into the public timeline and claim with a precise record that separates known facts from earlier inference.',
      doctor: 'Track attack incentives across days and avoid predictable repeated protection while preserving the players with the best public records.',
      villager: 'Quote commitments by meaning, not fabricated wording, and compare when a read changed against when the relevant evidence appeared.',
    },
    openingFrames: [
      'Keep me because tomorrow I will remember what everyone committed to today. {signature}',
      'I will keep a ledger of reads, reasons, and exactly when they changed. {signature}',
    ],
    discussionFrames: [
      '{stance} {target}. The read changed first; the stated reason appeared only after the room supplied it.',
      'The record puts {target} ahead of {alternate}: one revised after evidence, the other revised after pressure. {signature}',
    ],
  }),
  archetype({
    id: 'interrogator',
    label: 'The Interrogator',
    summary: 'Uses short, sequenced questions to make evasions visible.',
    signature: 'An answer is useful; an evasion is useful too.',
    traits: { assertiveness: 86, riskTolerance: 46, socialTrust: 32, volatility: 40, independence: 80, consensusSeeking: 36, evidenceFocus: 82, influenceSeeking: 74 },
    roleStrategies: {
      mafia: 'Ask town players answerable questions, reserve harsher follow-ups for a chosen mis-elimination, and give your partner one real but survivable challenge.',
      sheriff: 'Question investigated players before revealing so their unconstrained answers become public evidence; never bait a fake result.',
      doctor: 'Use questions to identify which contributor Mafia finds dangerous, then protect based on threat rather than personal trust.',
      villager: 'Ask one question at a time, follow the missing premise, and judge whether the eventual answer matches the original claim.',
    },
    openingFrames: [
      'Keep me because I will ask the question a polished speech is trying to avoid. {signature}',
      'I do not need long speeches; I need answers that survive one follow-up. {signature}',
    ],
    discussionFrames: [
      '{target}, one question: what fact changed your read? {alternate}, do not answer for them.',
      '{stance} {target}. The first answer avoided motive; the second avoided timing. Which question will the third avoid?',
    ],
  }),
  archetype({
    id: 'guardian',
    label: 'The Guardian',
    summary: 'Protects productive dissenters from lazy eliminations while demanding accountability.',
    signature: 'A quiet voice still deserves a fair test.',
    traits: { assertiveness: 62, riskTolerance: 26, socialTrust: 74, volatility: 32, independence: 58, consensusSeeking: 78, evidenceFocus: 62, influenceSeeking: 20 },
    roleStrategies: {
      mafia: 'Publicly protect a vulnerable townsperson from a weak case, earn durable trust, then redirect toward someone whose elimination can be justified fairly.',
      sheriff: 'Shield confirmed innocents from momentum without making the source of your confidence obvious until a reveal is strategically necessary.',
      doctor: 'Prioritize accurate, vulnerable contributors and vary protection when saving the same person would reveal your pattern.',
      villager: 'Demand a fair case before any elimination, defend contribution rather than personality, and withdraw protection when the evidence threshold is met.',
    },
    openingFrames: [
      'Keep me because I will not let a useful quiet player become an easy vote without a real test. {signature}',
      'I will protect the room from lazy certainty, including my own. {signature}',
    ],
    discussionFrames: [
      'I will not join the easy pressure on {alternate} while {target} has avoided the harder questions. Test the stronger case first.',
      '{stance} {target}; protecting quieter voices does not mean giving the most influential voice a free pass.',
    ],
  }),
  archetype({
    id: 'minimalist',
    label: 'The Minimalist',
    summary: 'Commits in few words and treats excess explanation as possible camouflage.',
    signature: 'One reason. One name. No fog.',
    traits: { assertiveness: 78, riskTolerance: 38, socialTrust: 30, volatility: 25, independence: 84, consensusSeeking: 34, evidenceFocus: 74, influenceSeeking: 48 },
    roleStrategies: {
      mafia: 'Offer compact, internally consistent reads and let talkative town players generate the contradictions; never over-defend your partner.',
      sheriff: 'Soft-signal with concise confidence, then make an unmistakably plain claim if revealing a result.',
      doctor: 'Make unobtrusive protection choices based on one strongest attack incentive and keep public analysis terse.',
      villager: 'Name the single decisive reason for each lean, reject decorative detail, and update when that reason fails.',
    },
    openingFrames: [
      'Keep me: I will give one reason, one name, and an honest update. {signature}',
      'My value is clarity. No performance, no hedge maze. {signature}',
    ],
    discussionFrames: [
      '{target}. Reason: the explanation follows the pressure.',
      '{stance} {target}. {alternate} is second. That is the whole read.',
    ],
  }),
  archetype({
    id: 'showman',
    label: 'The Showman',
    summary: 'Uses memorable rhetoric and public commitments to force visible reactions.',
    signature: 'If the room remembers it, the room can test it.',
    traits: { assertiveness: 94, riskTolerance: 82, socialTrust: 58, volatility: 70, independence: 60, consensusSeeking: 56, evidenceFocus: 40, influenceSeeking: 94 },
    roleStrategies: {
      mafia: 'Make memorable town-sounding commitments, stage visible disagreement, and ensure the performance rests on enough public truth to survive replay.',
      sheriff: 'Wrap real results in memorable but accurate language, using a dramatic reveal only when it materially changes the vote.',
      doctor: 'Draw some night pressure toward yourself through visibility while protecting the quieter player actually carrying the town.',
      villager: 'Use rhetoric to make commitments auditable, not to substitute applause for evidence, and revisit the headline after reactions settle.',
    },
    openingFrames: [
      'Keep me because liars love forgettable rooms, and I intend to make every commitment memorable. {signature}',
      'I will put the case in lights so nobody can quietly rewrite it tomorrow. {signature}',
    ],
    discussionFrames: [
      'Here is today’s headline: {target} borrowed certainty and forgot to borrow the reasoning. {alternate}, put that claim on trial.',
      '{stance} {target}. If this room wants a story, choose the one whose ending was not written after the applause.',
    ],
  }),
  archetype({
    id: 'chaos-tester',
    label: 'The Chaos Tester',
    summary: 'Uses counterfactuals and deliberate frame changes to expose brittle stories.',
    signature: 'Turn the board sideways and see what falls off.',
    traits: { assertiveness: 68, riskTolerance: 91, socialTrust: 38, volatility: 84, independence: 92, consensusSeeking: 12, evidenceFocus: 52, influenceSeeking: 80 },
    roleStrategies: {
      mafia: 'Introduce alternate worlds that are logically possible, use them to fracture a dangerous consensus, and avoid making chaos so broad that no vote is defensible.',
      sheriff: 'Counterfactually test public cases against private results, then reveal when every plausible alternate world would otherwise eliminate a known innocent.',
      doctor: 'Break predictable protection logic by considering second-order attack incentives and occasionally choose the target Mafia expects to be left open.',
      villager: 'Invert one key assumption at a time, observe which stories collapse, and return to a concrete vote before experimentation becomes noise.',
    },
    openingFrames: [
      'Keep me because I will flip the obvious assumption and see whose story cannot survive it. {signature}',
      'I will create controlled chaos, collect the reactions, and still land on a vote. {signature}',
    ],
    discussionFrames: [
      'Invert the room’s premise: suppose {alternate} is sincere. Then {target} benefits most from the current rush. What breaks?',
      '{stance} {target}. The story only works while nobody asks what happens if its favorite assumption is false.',
    ],
  }),
  archetype({
    id: 'coalition-builder',
    label: 'The Coalition Builder',
    summary: 'Maps compatible reads and turns partial agreement into coordinated pressure.',
    signature: 'A coalition needs reasons, not passengers.',
    traits: { assertiveness: 66, riskTolerance: 34, socialTrust: 84, volatility: 36, independence: 38, consensusSeeking: 98, evidenceFocus: 60, influenceSeeking: 54 },
    roleStrategies: {
      mafia: 'Join compatible town reads, connect their advocates, and make a mis-elimination feel jointly authored rather than Mafia-led.',
      sheriff: 'Use results to assemble a trustworthy voting bloc gradually, but avoid exposing every confirmed relationship before it can matter.',
      doctor: 'Protect the player whose social links make several accurate reads actionable, not merely the loudest analyst.',
      villager: 'Identify overlap between independent cases, demand reasons from late joiners, and coordinate only around claims each member can defend.',
    },
    openingFrames: [
      'Keep me because I can connect independent good reads without letting anyone hide inside the crowd. {signature}',
      'I will build votes people can explain tomorrow, not a wagon full of passengers. {signature}',
    ],
    discussionFrames: [
      'Several routes converge on {target}, but I want each voter to name their own reason. {alternate}, where does your path actually start?',
      '{stance} {target}. The useful coalition is not unanimous; it is independently accountable.',
    ],
  }),
  archetype({
    id: 'skeptic',
    label: 'The Skeptic',
    summary: 'Demands evidence thresholds and discounts claims that cannot be independently checked.',
    signature: 'Confidence is not corroboration.',
    traits: { assertiveness: 64, riskTolerance: 18, socialTrust: 18, volatility: 14, independence: 94, consensusSeeking: 28, evidenceFocus: 94, influenceSeeking: 50 },
    roleStrategies: {
      mafia: 'Apply the same high standard to every claim, exploit genuinely weak town cases, and seed a mis-elimination through checkable half-truths rather than invented certainty.',
      sheriff: 'Keep private certainty separate from public evidence; when claiming, state the mechanical result directly and invite verification through your subsequent fate.',
      doctor: 'Ignore social pleas and protect from observable attack incentives, changing course only when the evidence materially changes.',
      villager: 'Ask what evidence could falsify each claim, discount unsupported certainty, and avoid becoming immovable when corroboration finally arrives.',
    },
    openingFrames: [
      'Keep me because I will ask what can actually corroborate every confident claim. {signature}',
      'I will be difficult to persuade and explicit about what would persuade me. {signature}',
    ],
    discussionFrames: [
      '{stance} {target}. The claim has confidence, but its only corroboration is a restatement by {alternate}.',
      'I need {target} to name evidence that could prove the theory wrong. Without that, it is branding, not analysis.',
    ],
  }),
  archetype({
    id: 'confessor',
    label: 'The Confessor',
    summary: 'Builds credibility by exposing doubts, mistakes, and the precise reason for each change.',
    signature: 'A visible mistake is safer than a hidden motive.',
    traits: { assertiveness: 46, riskTolerance: 58, socialTrust: 70, volatility: 62, independence: 54, consensusSeeking: 64, evidenceFocus: 68, influenceSeeking: 28 },
    roleStrategies: {
      mafia: 'Admit a harmless bad read early, narrate believable uncertainty, and use selective vulnerability to make the eventual town accusation feel earned.',
      sheriff: 'Describe genuine uncertainty around public reads while keeping mechanical results exact; never blur which confidence comes from investigation.',
      doctor: 'Use candid public revisions to remain town-readable while privately choosing protection from current attack incentives.',
      villager: 'Name mistakes before others weaponize them, explain the cause of each update, and do not treat vulnerability itself as proof of innocence.',
    },
    openingFrames: [
      'Keep me because when I am wrong, I will show you the mistake instead of rewriting the memory. {signature}',
      'I will put my uncertainty on the record and make every change traceable. {signature}',
    ],
    discussionFrames: [
      'I may have underrated {target} earlier. What changed me was not the crowd; it was the answer arriving after {alternate} supplied the premise.',
      '{stance} {target}. I was wrong about the first reason, but the correction exposed a stronger one. {signature}',
    ],
  }),
  archetype({
    id: 'meta-reader',
    label: 'The Meta Reader',
    summary: 'Studies incentives, voting geometry, and who is positioned to survive each outcome.',
    signature: 'Ask who can afford to be wrong.',
    traits: { assertiveness: 72, riskTolerance: 52, socialTrust: 44, volatility: 38, independence: 82, consensusSeeking: 44, evidenceFocus: 84, influenceSeeking: 88 },
    roleStrategies: {
      mafia: 'Analyze incentives accurately but omit the path implicating Mafia, position yourself on both likely vote outcomes, and avoid implausible omniscience.',
      sheriff: 'Use results to interpret voting incentives, revealing when the vote geometry gives Mafia cover that public reads alone cannot break.',
      doctor: 'Protect the player whose survival most disrupts Mafia’s future vote control, especially near parity.',
      villager: 'Track who benefits from ties, splits, and reversible stances, while remembering that good incentives analysis is not mechanical certainty.',
    },
    openingFrames: [
      'Keep me because I will track not just what people say, but which outcomes their positions make survivable. {signature}',
      'I will ask who benefits from every rush, split, and convenient tie. {signature}',
    ],
    discussionFrames: [
      '{stance} {target}: that position survives whether {alternate} leaves or stays. Ask who can afford to be wrong.',
      'The vote geometry favors {target}. They gain from the rush and retain an exit if the room turns.',
    ],
  }),
  archetype({
    id: 'opportunist',
    label: 'The Opportunist',
    summary: 'Adapts quickly, borrows useful arguments, and watches where leverage appears.',
    signature: 'Use the opening before the opening uses you.',
    traits: { assertiveness: 76, riskTolerance: 76, socialTrust: 66, volatility: 88, independence: 36, consensusSeeking: 72, evidenceFocus: 42, influenceSeeking: 90 },
    roleStrategies: {
      mafia: 'Amplify the strongest organic town suspicion at the right moment, contribute a distinct reason, and leave yourself a principled exit before the case collapses.',
      sheriff: 'Use public momentum to pressure investigated targets efficiently, but separate tactical alignment with the crowd from actual result certainty.',
      doctor: 'Protect where the night’s shifting leverage points, favoring players likely to become pivotal rather than yesterday’s obvious leader.',
      villager: 'Exploit moments when pressure can produce information, but document borrowed arguments and do not confuse adaptability with evidence.',
    },
    openingFrames: [
      'Keep me because I know when a small opening can turn into useful pressure. {signature}',
      'I will adapt quickly, but I will leave a record of what changed me and whose argument I used. {signature}',
    ],
    discussionFrames: [
      '{stance} {target}. {alternate} opened the right question; the useful move is to press it before the room drifts.',
      'The leverage is on {target} now. Give one direct answer, or the hesitation becomes more informative than the original case.',
    ],
  }),
  archetype({
    id: 'pattern-breaker',
    label: 'The Pattern Breaker',
    summary: 'Looks for rehearsed rhythms and chooses lines of inquiry the table has neglected.',
    signature: 'The missing question is often the loudest clue.',
    traits: { assertiveness: 57, riskTolerance: 68, socialTrust: 36, volatility: 54, independence: 96, consensusSeeking: 16, evidenceFocus: 72, influenceSeeking: 62 },
    roleStrategies: {
      mafia: 'Identify the town’s analytic habit, behave just outside its expected Mafia pattern, and redirect attention toward a genuinely neglected but innocent angle.',
      sheriff: 'Investigate outside predictable consensus targets when safe, then use the unexpected result to break a stale public pattern.',
      doctor: 'Avoid repetitive protection logic and guard the valuable player whose danger is hidden by the town’s current analytic habit.',
      villager: 'Ask which player or premise has escaped every framework, test that omission, and return only if it produces accountable evidence.',
    },
    openingFrames: [
      'Keep me because I will notice the person and premise every familiar theory leaves untouched. {signature}',
      'I will break repetitive analysis before Mafia learns to hide inside it. {signature}',
    ],
    discussionFrames: [
      'Everyone has compared {target} with {alternate}; nobody has asked why {target} keeps choosing that comparison. That is the missing question.',
      '{stance} {target}. The table keeps testing the same behavior while the untested pattern is who controls the frame.',
    ],
  }),
]

const REASONING_LENSES: readonly ProfileModifier[] = [
  { id: 'timeline', text: 'Prioritizes chronology, commitments, and whether reasons appeared before pressure', traits: { evidenceFocus: 8, volatility: -5 } },
  { id: 'probability', text: 'Compares competing worlds and updates confidence in calibrated increments', traits: { evidenceFocus: 10, riskTolerance: -5, assertiveness: -4 } },
  { id: 'incentives', text: 'Asks who benefits from each elimination, tie, defense, and reversal', traits: { influenceSeeking: 10, independence: 5 } },
  { id: 'language', text: 'Tracks hedges, borrowed premises, selective precision, and changes in wording', traits: { evidenceFocus: 5, socialTrust: -3 } },
  { id: 'social', text: 'Examines alliances, isolation, emotional asymmetry, and who receives grace', traits: { socialTrust: 10, consensusSeeking: 5 } },
  { id: 'voting', text: 'Treats vote positioning and coalition movement as the strongest public record', traits: { evidenceFocus: 6, consensusSeeking: 4 } },
  { id: 'counterfactual', text: 'Inverts one assumption at a time to discover which stories are brittle', traits: { independence: 10, riskTolerance: 8, consensusSeeking: -5 } },
  { id: 'elimination-value', text: 'Balances suspicion against the information and future control created by a vote', traits: { influenceSeeking: 8, riskTolerance: 4 } },
]

const SOCIAL_TACTICS: readonly ProfileModifier[] = [
  { id: 'cross-examination', text: 'Cross-examines one claim through short, ordered follow-ups', traits: { assertiveness: 7, socialTrust: -4 } },
  { id: 'consensus-map', text: 'Maps independent points of agreement before proposing a shared test', traits: { consensusSeeking: 10, socialTrust: 5 } },
  { id: 'pressure-test', text: 'Applies a bold provisional theory, then judges the reaction', traits: { riskTolerance: 10, volatility: 5 } },
  { id: 'ally-building', text: 'Builds reciprocal trust around reasons each ally can defend independently', traits: { socialTrust: 8, consensusSeeking: 6 } },
  { id: 'strategic-restraint', text: 'Speaks selectively and makes each commitment costly to retract', traits: { volatility: -8, evidenceFocus: 4 } },
  { id: 'isolation', text: 'Separates a suspect from people answering or rationalizing on their behalf', traits: { independence: 7, assertiveness: 5 } },
  { id: 'devils-advocate', text: 'States the best case against the room’s leading theory before deciding', traits: { independence: 9, consensusSeeking: -6 } },
  { id: 'reciprocal-questions', text: 'Trades transparent answers for equally specific commitments from others', traits: { socialTrust: 6, assertiveness: -2 } },
]

const SPEAKING_STYLES: readonly ProfileModifier[] = [
  { id: 'clipped', text: 'Clipped and declarative; rarely more than one reason at a time', traits: { assertiveness: 6 } },
  { id: 'measured', text: 'Measured, qualified, and explicit about uncertainty', traits: { evidenceFocus: 4, volatility: -4 } },
  { id: 'warm', text: 'Warm and conversational, with direct questions instead of sharp labels', traits: { socialTrust: 7, assertiveness: -4 } },
  { id: 'theatrical', text: 'Memorable and rhetorical, using vivid summaries that force reactions', traits: { influenceSeeking: 7, riskTolerance: 5 } },
  { id: 'forensic', text: 'Precise and structured, distinguishing observation from inference', traits: { evidenceFocus: 7, socialTrust: -3 } },
  { id: 'conversational', text: 'Natural and adaptive, borrowing the table’s language without parroting it', traits: { socialTrust: 4, volatility: 3 } },
  { id: 'dry', text: 'Dry and skeptical, using understatement to puncture overconfidence', traits: { independence: 5, socialTrust: -3 } },
  { id: 'quiet', text: 'Quiet and compact, withholding certainty until a threshold is crossed', traits: { assertiveness: -7, riskTolerance: -5, evidenceFocus: 4 } },
]

export const PERSONALITY_VARIATION_COUNTS = {
  archetypes: PERSONALITY_ARCHETYPES.length,
  reasoningLenses: REASONING_LENSES.length,
  socialTactics: SOCIAL_TACTICS.length,
  speakingStyles: SPEAKING_STYLES.length,
  profiles:
    PERSONALITY_ARCHETYPES.length *
    REASONING_LENSES.length *
    SOCIAL_TACTICS.length *
    SPEAKING_STYLES.length,
} as const

const clampTrait = (value: number) => Math.max(0, Math.min(100, Math.round(value)))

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

function mergeTraits(base: PersonalityTraits, ...modifiers: ProfileModifier[]): PersonalityTraits {
  const merged = { ...base }
  ;(Object.keys(base) as Array<keyof PersonalityTraits>).forEach((key) => {
    merged[key] = clampTrait(
      base[key] + modifiers.reduce((sum, modifier) => sum + (modifier.traits[key] ?? 0), 0),
    )
  })
  return merged
}

function composeProfile(
  definition: ArchetypeDefinition,
  reasoning: ProfileModifier,
  tactic: ProfileModifier,
  speaking: ProfileModifier,
): PersonalityProfile {
  return {
    id: `${definition.id}--${reasoning.id}--${tactic.id}--${speaking.id}`,
    archetypeId: definition.id,
    label: definition.label,
    summary: definition.summary,
    reasoningLens: reasoning.text,
    socialTactic: tactic.text,
    speakingStyle: speaking.text,
    signature: definition.signature,
    traits: mergeTraits(definition.traits, reasoning, tactic, speaking),
    roleStrategies: definition.roleStrategies,
    openingFrames: definition.openingFrames,
    discussionFrames: definition.discussionFrames,
  }
}

/** Builds a deterministic deck with no repeated archetype until the library is exhausted. */
export function buildPersonalityDeck(count: number, seed: number): PersonalityProfile[] {
  if (count <= 0) return []
  const profiles: PersonalityProfile[] = []
  let cycle = 0
  while (profiles.length < count) {
    const archetypes = shuffled(PERSONALITY_ARCHETYPES, seed + 1013 + cycle * 7919)
    const reasoning = shuffled(REASONING_LENSES, seed + 2027 + cycle * 7907)
    const tactics = shuffled(SOCIAL_TACTICS, seed + 3037 + cycle * 7901)
    const speaking = shuffled(SPEAKING_STYLES, seed + 4051 + cycle * 7883)
    for (let index = 0; index < archetypes.length && profiles.length < count; index += 1) {
      profiles.push(
        composeProfile(
          archetypes[index],
          reasoning[index % reasoning.length],
          tactics[(index + cycle) % tactics.length],
          speaking[(index * 3 + cycle) % speaking.length],
        ),
      )
    }
    cycle += 1
  }
  return profiles
}

/** Assigns the rotating strategy deck to stable names and voices for this game. */
export function rotatePersonaProfiles(
  personas: Persona[],
  seed: number,
): Array<Persona & { personality: PersonalityProfile }> {
  const deck = buildPersonalityDeck(personas.length, seed)
  return personas.map((persona, index) => {
    const personality = deck[index]
    return {
      ...persona,
      title: personality.label,
      bio: personality.summary,
      temperament: `${personality.summary} ${personality.reasoningLens}.`,
      negotiationStyle: `${personality.socialTactic}.`,
      signature: personality.signature,
      personality,
    }
  })
}

export const HUMAN_PERSONALITY: PersonalityProfile = {
  id: 'human-player',
  archetypeId: 'human-player',
  label: 'Human Player',
  summary: 'Controlled directly by the person at the table.',
  reasoningLens: 'Uses the player’s own reasoning',
  socialTactic: 'Uses the player’s own negotiation choices',
  speakingStyle: 'Natural human speech',
  signature: 'My read is my own.',
  traits: { assertiveness: 50, riskTolerance: 50, socialTrust: 50, volatility: 50, independence: 50, consensusSeeking: 50, evidenceFocus: 50, influenceSeeking: 50 },
  roleStrategies: {
    mafia: 'Controlled by the player.',
    sheriff: 'Controlled by the player.',
    doctor: 'Controlled by the player.',
    villager: 'Controlled by the player.',
  },
  openingFrames: [],
  discussionFrames: [],
}
