import { useId, type CSSProperties } from 'react'
import { CREATURE_COLORS, type CreatureGenome } from '../../shared/creatures'

function shade(hex: string, factor: number) {
  return `#${[1, 3, 5].map((start) => Math.round(parseInt(hex.slice(start, start + 2), 16) * factor).toString(16).padStart(2, '0')).join('')}`
}

/** A complete creature illustration also renders on devices without WebGL. */
export function CreatureFallback({ genome, style }: { genome: CreatureGenome; style?: CSSProperties }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const palette = CREATURE_COLORS[genome.color]
  const body = `url(#${uid}-body)`, accent = `url(#${uid}-accent)`
  const top = [49, 13, 30, 12, 40, 0][genome.species]
  const sleepy = genome.eyes === 1, cheeky = genome.eyes === 2, starry = genome.eyes === 3
  const eyeY = genome.species === 3 ? 135 : 142
  return <svg viewBox={`0 ${top} 240 ${242 - top}`} fill="none" aria-hidden="true" style={{ display: 'block', width: '100%', height: '100%', ...style }}>
    <defs>
      <radialGradient id={`${uid}-body`} cx=".31" cy=".2" r=".91"><stop stopColor="#fff6e9" /><stop offset=".23" stopColor={palette.body} /><stop offset="1" stopColor={shade(palette.body, 0.76)} /></radialGradient>
      <radialGradient id={`${uid}-accent`} cx=".3" cy=".2" r=".9"><stop stopColor="#fff1d4" /><stop offset=".28" stopColor={palette.accent} /><stop offset="1" stopColor={shade(palette.accent, 0.79)} /></radialGradient>
      <radialGradient id={`${uid}-white`} cx=".33" cy=".23" r=".85"><stop stopColor="#ffffff" /><stop offset="1" stopColor="#e7e0c9" /></radialGradient>
      <radialGradient id={`${uid}-shadow`}><stop stopColor="#384d44" stopOpacity=".22" /><stop offset="1" stopColor="#384d44" stopOpacity="0" /></radialGradient>
      <linearGradient id={`${uid}-shine`} x1="55" x2="149" y1="102" y2="166" gradientUnits="userSpaceOnUse"><stop stopColor="#fffbed" stopOpacity=".35" /><stop offset="1" stopColor="#fffbed" stopOpacity="0" /></linearGradient>
    </defs>
    <ellipse cx="120" cy="218" rx="90" ry="17" fill={`url(#${uid}-shadow)`} />
    {genome.species === 2 && <><path d="M169 186c37 23 51-4 42-34" stroke={palette.body} strokeWidth="12" strokeLinecap="round" /><path d="m210 131 13 22-19 3Z" fill={accent} stroke={palette.accent} strokeWidth="3" strokeLinejoin="round" /></>}
    {genome.species === 3 && <>
      <ellipse cx="67" cy="127" rx="43" ry="62" transform="rotate(-25 67 127)" fill={accent} />
      <ellipse cx="173" cy="127" rx="43" ry="62" transform="rotate(25 173 127)" fill={accent} />
      <ellipse cx="74" cy="174" rx="41" ry="31" transform="rotate(-15 74 174)" fill={body} />
      <ellipse cx="166" cy="174" rx="41" ry="31" transform="rotate(15 166 174)" fill={body} />
      {[59, 181].map((x) => <g key={x}><ellipse cx={x} cy="110" rx="14" ry="23" fill="#fff1cf" fillOpacity=".83" /><ellipse cx={x} cy="110" rx="7" ry="12" fill={body} /></g>)}
      <path d="M106 91c1-30-8-49-21-53m50 53c-1-30 8-49 21-53" stroke="#75616c" strokeWidth="4" strokeLinecap="round" />
      <circle cx="84" cy="37" r="7" fill={accent} /><circle cx="157" cy="37" r="7" fill={accent} />
    </>}
    {genome.species === 4 && [-1, 1].map((side) => <g key={side} transform={`translate(${120 + side * 61} 137) scale(${side} 1)`}>
      <path d="M0-22V28" stroke={palette.accent} strokeWidth="13" strokeLinecap="round" />
      <path d="m2-19 21-18M4 0l29-7M3 19l24 13" stroke={palette.accent} strokeWidth="15" strokeLinecap="round" />
      <path d="m5-21 16-13M7 0l23-4M6 20l19 10" stroke="#fff5df" strokeOpacity=".27" strokeWidth="4" strokeLinecap="round" />
    </g>)}
    {genome.species === 5 && <>
      <ellipse cx="94" cy="78" rx="17" ry="59" transform="rotate(-12 94 78)" fill={body} /><ellipse cx="145" cy="78" rx="17" ry="59" transform="rotate(12 145 78)" fill={body} />
      <ellipse cx="94" cy="75" rx="9" ry="43" transform="rotate(-12 94 75)" fill={accent} /><ellipse cx="145" cy="75" rx="9" ry="43" transform="rotate(12 145 75)" fill={accent} />
    </>}
    {genome.species === 2 && <>
      <path d="m79 105-4-41c-1-5 4-7 7-2l17 37m43 0 17-37c3-5 8-3 7 2l-4 41" fill="#eddbb8" />
      <path d="m62 119-27-15c-4-2-5 1-3 6l18 31m129-22 27-15c4-2 5 1 3 6l-18 31" fill={body} />
      <path d="m55 122-15-9 10 17m136-8 15-9-10 17" stroke={palette.accent} strokeWidth="5" strokeLinecap="round" />
    </>}
    {genome.species === 1 && <>
      <path d="M120 104c-6-31 0-48 10-58" stroke="#729966" strokeWidth="9" strokeLinecap="round" />
      <ellipse cx="100" cy="59" rx="29" ry="12" transform="rotate(25 100 59)" fill={accent} /><ellipse cx="147" cy="41" rx="29" ry="12" transform="rotate(-28 147 41)" fill="#93b783" />
      <path d="m77 50 43 18m6-17 39-19" stroke="#749760" strokeWidth="2" strokeLinecap="round" />
    </>}
    <ellipse cx="92" cy="206" rx="24" ry="12" fill={body} /><ellipse cx="149" cy="206" rx="24" ry="12" fill={body} />
    <ellipse cx="65" cy="170" rx="17" ry="29" transform="rotate(23 65 170)" fill={body} /><ellipse cx="176" cy="170" rx="17" ry="29" transform="rotate(-23 176 170)" fill={body} />
    {genome.species === 0 ? <path d="M60 153c-3-33 9-63 31-64 9-13 23-10 34-2 23-11 43 5 47 21 16 13 19 46 8 65-8 24-31 35-59 35-41 0-62-17-61-55Z" fill={body} /> : <ellipse cx="120" cy={genome.species === 3 ? 151 : 154} rx={genome.species === 3 ? 48 : genome.species === 4 ? 69 : 62} ry={genome.species === 5 ? 58 : 62} fill={body} />}
    <ellipse cx="120" cy="180" rx="25" ry="19" fill={accent} opacity=".65" />
    <path d="M75 132c3-24 19-35 37-34" stroke={`url(#${uid}-shine)`} strokeWidth="16" strokeLinecap="round" />
    {genome.species === 5 && <><ellipse cx="120" cy="165" rx="21" ry="13" fill="#fff0d5" /><ellipse cx="120" cy="157" rx="5" ry="3.5" fill={palette.accent} /></>}
    {[98, 143].map((x, index) => cheeky && index === 0 ? <path key={x} d={`m${x - 11} ${eyeY + 2}q11-13 22 0`} stroke="#3e3b48" strokeWidth="4" strokeLinecap="round" /> : <g key={x}>
      <ellipse cx={x + 1} cy={eyeY + 3} rx="18" ry={sleepy ? 12 : 22} fill="#596659" opacity=".13" />
      <ellipse cx={x} cy={eyeY} rx="17" ry={sleepy ? 11 : 22} fill={`url(#${uid}-white)`} />
      {starry ? <path d={`m${x} ${eyeY - 12} 3.3 7.5 8.2 1-6.1 5.7 1.6 8.1-7-4.2-7 4.2 1.6-8.1-6.1-5.7 8.2-1Z`} fill="#463e57" /> : <><ellipse cx={x + (genome.variant % 3 - 1)} cy={eyeY + (sleepy ? 2 : 0)} rx="7" ry={sleepy ? 7.5 : 11} fill="#343440" /><ellipse cx={x - 2} cy={eyeY - (sleepy ? 1 : 5)} rx="2.3" ry="3" fill="white" />{!sleepy && <circle cx={x + 3} cy={eyeY + 5} r="1.3" fill="white" />}</>}
    </g>)}
    {!starry && <path d={`M88 ${eyeY - (sleepy ? 19 : 28)}q10-5 18-1m27 0q8-4 17${cheeky ? '-7' : ' 1'}`} stroke="#6e5860" strokeWidth="2.8" strokeLinecap="round" />}
    <ellipse cx="80" cy={eyeY + 20} rx="9" ry="4.5" fill="#e69296" opacity=".6" /><ellipse cx="160" cy={eyeY + 20} rx="9" ry="4.5" fill="#e69296" opacity=".6" />
    <path d={`M112 ${eyeY + 28}q9 7 18-1`} stroke="#684850" strokeWidth="3" strokeLinecap="round" />
    {cheeky && <ellipse cx="125" cy={eyeY + 32} rx="4" ry="3" fill="#ec909d" />}
    {genome.variant % 3 === 0 && <g fill={palette.accent}><ellipse cx="109" cy={eyeY - 38} rx="3" ry="4" /><ellipse cx="120" cy={eyeY - 40} rx="3" ry="4" /><ellipse cx="131" cy={eyeY - 38} rx="3" ry="4" /></g>}
    {genome.accessory === 1 && <>
      <path d="M57 143v-13a63 63 0 0 1 126 0v13" stroke="#3f4054" strokeWidth="8" strokeLinecap="round" />
      <rect x="49" y="130" width="21" height="40" rx="10" fill="#383b4c" /><rect x="172" y="130" width="21" height="40" rx="10" fill="#383b4c" />
      <rect x="46" y="135" width="14" height="31" rx="7" fill={accent} /><rect x="183" y="135" width="14" height="31" rx="7" fill={accent} />
    </>}
    {genome.accessory === 2 && <g transform="translate(79 104) rotate(-18)">
      {Array.from({ length: 5 }, (_, index) => <ellipse key={index} cx="0" cy="-11" rx="7" ry="10" transform={`rotate(${index * 72})`} fill="#fff1c6" />)}<circle r="7" fill="#e6b45c" /><circle cx="-1" cy="-1" r="2.5" fill="#f6d785" />
    </g>}
    {genome.accessory === 3 && <g transform="translate(127 96) rotate(10)">
      <path d="m-25 0-6-28 18 12 12-22 12 22 18-12-6 28Z" fill="#e9c16d" stroke="#efd493" strokeWidth="2" strokeLinejoin="round" /><ellipse cy="1" rx="25" ry="6" fill="#d2a151" /><path d="M-24-3Q0 4 24-3" stroke="#f4d999" strokeWidth="5" /><ellipse cx="0" cy="-8" rx="4" ry="5" fill={palette.accent} />
    </g>}
    {genome.accessory === 4 && <><path d="m139 191 5 30q5 5 17-2l-6-35Z" fill={accent} /><path d="M75 181q43 18 88 0" stroke={palette.accent} strokeWidth="18" strokeLinecap="round" /><path d="m145 209 13-3" stroke="#fff1cf" strokeWidth="3" strokeLinecap="round" /></>}
  </svg>
}
