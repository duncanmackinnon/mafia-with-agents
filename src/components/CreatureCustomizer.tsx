import { useState } from 'react'
import { Check, Dices, SlidersHorizontal } from 'lucide-react'
import { CharacterPortrait } from './CharacterPortrait'
import { CREATURE_ACCESSORIES, CREATURE_COLORS, CREATURE_EYES, CREATURE_SPECIES, decodeCreature, encodeCreature, randomCreature } from '../shared/creatures'

const STORAGE_KEY = 'mafia-creature-v1'

export function initialCreature(): string {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved && /^[a-zA-Z0-9_-]{1,64}$/.test(saved)) return encodeCreature(decodeCreature(saved))
  } catch { /* The editor still works when browser storage is unavailable. */ }
  return encodeCreature(randomCreature())
}

export function rememberCreature(avatarId: string) {
  try { localStorage.setItem(STORAGE_KEY, encodeCreature(decodeCreature(avatarId))) } catch { /* Local preference is optional. */ }
}

export function CreatureCustomizer({ value, onChange, expanded = false }: { value: string; onChange: (value: string) => void; expanded?: boolean }) {
  const [open, setOpen] = useState(expanded)
  const genome = decodeCreature(value)
  const palette = CREATURE_COLORS[genome.color]
  const change = (field: 'species' | 'color' | 'eyes' | 'accessory', index: number) => onChange(encodeCreature({ ...genome, [field]: index }))
  return <div className={`creature-customizer ${open ? 'is-expanded' : ''}`}>
    <div className="creature-identity">
      <div className="creature-mini"><CharacterPortrait seed={value} human /></div>
      <div><span className="creature-eyebrow">YOUR LITTLE ACCOMPLICE</span><strong>{palette.name} {CREATURE_SPECIES[genome.species]}</strong><small>A face only an alibi could love.</small></div>
      <button type="button" className="creature-shuffle" onClick={() => onChange(encodeCreature(randomCreature()))} aria-label="Randomize creature" title="Randomize creature"><Dices size={19} /></button>
    </div>
    <button type="button" className="creature-edit-toggle" aria-expanded={open} onClick={() => setOpen(!open)}><SlidersHorizontal size={15} />{open ? 'Close creature editor' : 'Customize your creature'}<span aria-hidden="true">{open ? '−' : '+'}</span></button>
    {open && <div className="creature-editor">
      <div className="creature-preview"><CharacterPortrait seed={value} interactive /><span className="creature-preview-label">MADE FOR MISCHIEF</span><span className="creature-preview-hint">Drag to turn · Arrow keys work too</span></div>
      <fieldset><legend>Creature</legend><div className="creature-options">{CREATURE_SPECIES.map((label, index) => <button type="button" key={label} aria-pressed={genome.species === index} onClick={() => change('species', index)}>{label}</button>)}</div></fieldset>
      <fieldset><legend>Color <span>{palette.name}</span></legend><div className="creature-colors">{CREATURE_COLORS.map((color, index) => <button type="button" key={color.name} style={{ background: color.body, color: '#17232a' }} aria-label={`${color.name} color`} aria-pressed={genome.color === index} onClick={() => change('color', index)}>{genome.color === index && <Check size={16} strokeWidth={3} />}</button>)}</div></fieldset>
      <fieldset><legend>Eyes</legend><div className="creature-options">{CREATURE_EYES.map((label, index) => <button type="button" key={label} aria-pressed={genome.eyes === index} onClick={() => change('eyes', index)}>{label}</button>)}</div></fieldset>
      <fieldset><legend>Extra personality</legend><div className="creature-options">{CREATURE_ACCESSORIES.map((label, index) => <button type="button" key={label} aria-pressed={genome.accessory === index} onClick={() => change('accessory', index)}>{label}</button>)}</div></fieldset>
    </div>}
  </div>
}
