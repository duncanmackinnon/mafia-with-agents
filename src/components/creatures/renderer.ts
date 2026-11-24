import * as THREE from 'three'
import { CREATURE_COLORS, encodeCreature, normalizeCreature, type CreatureGenome } from '../../shared/creatures'

type CreatureModel = { group: THREE.Group; eyes: THREE.Group[]; centerY: number; height: number; width: number }
type Studio = { renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.OrthographicCamera; floor: THREE.Mesh; current?: THREE.Group }
export interface CreaturePose { yaw: number; pitch: number; time?: number }

const sphere = new THREE.SphereGeometry(1, 32, 24)
const cone = new THREE.ConeGeometry(1, 1, 28)
const ring = new THREE.TorusGeometry(1, 0.105, 12, 48)
const headband = new THREE.TorusGeometry(0.72, 0.065, 12, 48, Math.PI)
const materials = new Map<string, THREE.MeshStandardMaterial>()
const models = new Map<string, CreatureModel>()
const stills = new Map<string, HTMLCanvasElement>()
const MODEL_LIMIT = 24
const STILL_LIMIT = 72
let studio: Studio | undefined
let unavailable = false

function material(color: string, roughness = 0.52) {
  const key = `${color}:${roughness}`
  let value = materials.get(key)
  if (!value) { value = new THREE.MeshStandardMaterial({ color, roughness, metalness: 0 }); materials.set(key, value) }
  return value
}

function shape(group: THREE.Group, color: string, position: number[], scale: number[], geometry: THREE.BufferGeometry = sphere, rotation = 0) {
  const mesh = new THREE.Mesh(geometry, material(color))
  mesh.position.set(position[0], position[1], position[2])
  mesh.scale.set(scale[0], scale[1], scale[2])
  mesh.rotation.z = rotation
  mesh.castShadow = true; mesh.receiveShadow = true
  group.add(mesh)
  return mesh
}

function curve(group: THREE.Group, color: string, points: number[][], thickness = 0.025) {
  const path = new THREE.CatmullRomCurve3(points.map((point) => new THREE.Vector3(...point)))
  const geometry = new THREE.TubeGeometry(path, 22, thickness, 8, false)
  geometry.userData.creatureOwned = true
  const mesh = new THREE.Mesh(geometry, material(color))
  mesh.castShadow = true
  group.add(mesh)
  return mesh
}

function star(group: THREE.Group, color: string, x: number, y: number, z: number, radius: number) {
  const outline = new THREE.Shape()
  for (let index = 0; index < 10; index++) {
    const angle = Math.PI / 2 + index * Math.PI / 5
    const distance = index % 2 ? radius * 0.44 : radius
    const px = Math.cos(angle) * distance, py = Math.sin(angle) * distance
    if (index === 0) outline.moveTo(px, py); else outline.lineTo(px, py)
  }
  outline.closePath()
  const geometry = new THREE.ExtrudeGeometry(outline, { depth: 0.018, bevelEnabled: true, bevelThickness: 0.006, bevelSize: 0.006, bevelSegments: 2, steps: 1 })
  geometry.userData.creatureOwned = true
  const mesh = new THREE.Mesh(geometry, material(color, 0.3))
  mesh.position.set(x, y, z)
  group.add(mesh)
}

function addFace(group: THREE.Group, genome: CreatureGenome, front: number, faceY: number): THREE.Group[] {
  const eyeGroups: THREE.Group[] = []
  for (const side of [-1, 1]) {
    const eye = new THREE.Group()
    eye.position.set(side * 0.245, faceY, front)
    group.add(eye)
    const sleepy = genome.eyes === 1
    const wink = genome.eyes === 2 && side === -1
    if (wink) {
      curve(eye, '#343443', [[-0.125, 0.02, 0.048], [0, 0.095, 0.073], [0.125, 0.02, 0.048]], 0.025)
    } else {
      shape(eye, '#fff9e9', [0, 0, 0], [0.19, sleepy ? 0.137 : 0.23, 0.085])
      if (genome.eyes === 3) star(eye, '#403a57', 0, 0.01, 0.08, 0.12)
      else {
        const look = ((genome.variant % 5) - 2) * 0.008
        const pupil = shape(eye, '#323241', [look, sleepy ? -0.016 : 0.005, 0.082], [0.077, sleepy ? 0.085 : 0.119, 0.032])
        pupil.material = material('#323241', 0.2)
        shape(eye, '#ffffff', [look - 0.023, sleepy ? 0.018 : 0.053, 0.114], [0.022, 0.031, 0.013])
        if (!sleepy) shape(eye, '#ffffff', [look + 0.025, -0.04, 0.111], [0.011, 0.015, 0.009])
      }
      eyeGroups.push(eye)
    }
    const browY = sleepy ? 0.215 : 0.30
    if (genome.eyes !== 3) curve(eye, '#5b4c53', [[-0.086, browY, 0], [0, browY + (side === 1 && genome.eyes === 2 ? 0.04 : 0.016), 0.015], [0.073, browY - 0.012, 0]], 0.017)
  }
  shape(group, '#e99491', [-0.43, faceY - 0.20, front - 0.033], [0.10, 0.054, 0.024])
  shape(group, '#e99491', [0.43, faceY - 0.20, front - 0.033], [0.10, 0.054, 0.024])
  curve(group, '#5b4148', [[-0.10, faceY - 0.285, front + 0.014], [0, faceY - 0.32, front + 0.034], [0.10, faceY - 0.28, front + 0.014]], 0.021)
  if (genome.eyes === 2) shape(group, '#e98f97', [0.055, faceY - 0.322, front + 0.034], [0.046, 0.039, 0.013])
  return eyeGroups
}

function addAccessory(group: THREE.Group, genome: CreatureGenome) {
  const palette = CREATURE_COLORS[genome.color]
  if (genome.accessory === 1) {
    const band = shape(group, '#383b4c', [0, 0.13, 0.02], [1, 1, 1], headband)
    band.rotation.x = -0.1
    for (const side of [-1, 1]) {
      shape(group, '#383b4c', [side * 0.73, 0.13, 0.09], [0.13, 0.245, 0.205])
      shape(group, palette.accent, [side * 0.80, 0.14, 0.13], [0.10, 0.205, 0.17])
      shape(group, '#fff3d0', [side * 0.855, 0.16, 0.20], [0.014, 0.055, 0.042])
    }
  } else if (genome.accessory === 2) {
    const flower = new THREE.Group(); flower.position.set(-0.47, 0.65, 0.33); flower.rotation.z = -0.3
    group.add(flower)
    for (let index = 0; index < 5; index++) {
      const angle = index * Math.PI * 2 / 5
      shape(flower, '#fff2c9', [Math.sin(angle) * 0.125, Math.cos(angle) * 0.125, 0], [0.087, 0.115, 0.045], sphere, -angle)
    }
    shape(flower, '#eab75f', [0, 0, 0.055], [0.087, 0.087, 0.045])
  } else if (genome.accessory === 3) {
    const crown = new THREE.Group(); crown.position.set(0.10, 0.75, 0.03); crown.rotation.z = -0.17
    group.add(crown)
    const rim = shape(crown, '#e7bb63', [0, 0, 0], [0.27, 0.27, 0.5], ring); rim.rotation.x = Math.PI / 2
    for (let index = 0; index < 5; index++) {
      const angle = index * Math.PI * 2 / 5
      shape(crown, '#edc774', [Math.sin(angle) * 0.25, 0.14, Math.cos(angle) * 0.25], [0.075, 0.26, 0.075], cone)
      shape(crown, '#f5dea6', [Math.sin(angle) * 0.25, 0.27, Math.cos(angle) * 0.25], [0.04, 0.04, 0.04])
    }
    shape(crown, palette.accent, [0, 0.075, 0.28], [0.055, 0.065, 0.025])
  } else if (genome.accessory === 4) {
    shape(group, palette.accent, [0, -0.405, 0.39], [0.59, 0.15, 0.22])
    shape(group, palette.accent, [0.34, -0.625, 0.47], [0.13, 0.29, 0.085], sphere, -0.22)
    curve(group, '#fff1cb', [[0.28, -0.70, 0.548], [0.35, -0.72, 0.555], [0.43, -0.73, 0.54]], 0.012)
  }
}

function createModel(input: CreatureGenome): CreatureModel {
  const genome = normalizeCreature(input)
  const { body, accent } = CREATURE_COLORS[genome.color]
  const group = new THREE.Group()
  const width = 0.96 + (genome.variant % 5) * 0.018
  let front = 0.535, faceY = 0.12
  if (genome.species === 0) {
    shape(group, body, [0, -0.025, 0], [0.76 * width, 0.72, 0.565])
    shape(group, body, [-0.29, 0.55, -0.025], [0.25, 0.20, 0.31])
    shape(group, body, [0.13, 0.61, -0.07], [0.29, 0.18, 0.31])
    shape(group, accent, [0, -0.36, 0.48], [0.28, 0.20, 0.08])
  } else if (genome.species === 1) {
    shape(group, body, [0, -0.08, 0], [0.66 * width, 0.67, 0.53])
    shape(group, body, [0, 0.26, 0.005], [0.58, 0.47, 0.49])
    curve(group, '#6c9160', [[0, 0.65, -0.01], [0.025, 0.92, -0.02], [0.11, 1.08, 0]], 0.055)
    shape(group, accent, [-0.18, 0.96, 0.01], [0.31, 0.135, 0.10], sphere, -0.45)
    shape(group, '#87ae7b', [0.21, 1.12, -0.01], [0.30, 0.13, 0.10], sphere, 0.52)
    curve(group, '#70905e', [[-0.39, 1.055, 0.085], [-0.18, 0.96, 0.11], [0.02, 0.87, 0.06]], 0.009)
    front = 0.505; faceY = 0.16
  } else if (genome.species === 2) {
    shape(group, body, [0, -0.02, 0], [0.72 * width, 0.70, 0.55])
    for (const side of [-1, 1]) {
      shape(group, '#f1ddb5', [side * 0.44, 0.72, -0.04], [0.15, 0.39, 0.15], cone, -side * 0.30)
      shape(group, body, [side * 0.72, 0.26, -0.015], [0.21, 0.36, 0.16], cone, -side * 1.08)
      shape(group, accent, [side * 0.75, 0.28, 0.06], [0.085, 0.15, 0.055], sphere, -side * 1.08)
    }
    curve(group, body, [[0.45, -0.57, -0.13], [0.90, -0.43, -0.18], [1.03, -0.09, -0.13], [0.98, 0.15, -0.10]], 0.072)
    shape(group, accent, [0.97, 0.20, -0.10], [0.13, 0.17, 0.11], cone, 0.1)
  } else if (genome.species === 3) {
    for (const side of [-1, 1]) {
      shape(group, accent, [side * 0.61, 0.24, -0.11], [0.60, 0.64, 0.16], sphere, -side * 0.35)
      shape(group, body, [side * 0.58, -0.30, -0.075], [0.48, 0.37, 0.17], sphere, side * 0.3)
      shape(group, '#fff0cf', [side * 0.86, 0.36, 0.027], [0.15, 0.22, 0.032], sphere, -side * 0.4)
      shape(group, body, [side * 0.86, 0.37, 0.058], [0.062, 0.10, 0.022], sphere, -side * 0.4)
      curve(group, '#65565b', [[side * 0.19, 0.64, -0.01], [side * 0.28, 0.93, 0], [side * 0.40, 1.08, 0.025]], 0.025)
      shape(group, accent, [side * 0.40, 1.08, 0.025], [0.072, 0.082, 0.065])
    }
    shape(group, body, [0, -0.10, 0], [0.48, 0.63, 0.45])
    shape(group, body, [0, 0.31, 0.035], [0.54, 0.44, 0.46])
    front = 0.49; faceY = 0.27
  } else if (genome.species === 4) {
    shape(group, body, [0, -0.14, 0], [0.66 * width, 0.60, 0.53])
    shape(group, body, [0, 0.17, 0], [0.77, 0.49, 0.52])
    for (const side of [-1, 1]) {
      shape(group, accent, [side * 0.78, 0.18, -0.025], [0.13, 0.37, 0.13])
      for (let branch = 0; branch < 3; branch++) shape(group, accent, [side * (0.91 + (branch === 1 ? 0.05 : 0)), 0.39 - branch * 0.22, 0.005], [0.13, 0.25, 0.105], sphere, -side * (0.6 + branch * 0.27))
    }
    shape(group, accent, [0.24, -0.44, -0.48], [0.20, 0.10, 0.67], sphere, -0.3)
    front = 0.52; faceY = 0.18
  } else {
    shape(group, body, [0, -0.28, 0], [0.58 * width, 0.53, 0.48])
    shape(group, body, [0, 0.16, 0], [0.66, 0.62, 0.54])
    for (const side of [-1, 1]) {
      const angle = -side * (0.15 + genome.variant % 3 * 0.03)
      shape(group, body, [side * 0.28, 0.95, -0.04], [0.19, 0.61, 0.18], sphere, angle)
      shape(group, accent, [side * 0.285, 0.96, 0.113], [0.105, 0.46, 0.038], sphere, angle)
    }
    shape(group, '#fff0da', [0, -0.04, 0.493], [0.24, 0.16, 0.085])
    shape(group, accent, [0, 0.01, 0.58], [0.054, 0.038, 0.025])
    shape(group, body, [0.46, -0.48, -0.39], [0.22, 0.22, 0.23])
    front = 0.525; faceY = 0.24
  }
  for (const side of [-1, 1]) {
    shape(group, body, [side * 0.59, -0.26, 0.025], [0.19, 0.29, 0.24], sphere, side * 0.47)
    shape(group, body, [side * 0.32, -0.74, 0.18], [0.24, 0.16, 0.31])
    shape(group, accent, [side * 0.34, -0.675, 0.43], [0.09, 0.028, 0.055])
  }
  const eyes = addFace(group, genome, front, faceY)
  addAccessory(group, genome)
  if (genome.variant % 3 === 0) for (let index = 0; index < 3; index++) shape(group, accent, [-0.17 + index * 0.135, faceY + 0.42, front * 0.65], [0.03, 0.045, 0.02])
  const bounds = new THREE.Box3().setFromObject(group)
  const size = bounds.getSize(new THREE.Vector3())
  return { group, eyes, centerY: (bounds.max.y + bounds.min.y) / 2, height: size.y, width: Math.max(size.x, size.z) }
}

function disposeModel(model: CreatureModel) {
  model.group.traverse((object) => {
    if (object instanceof THREE.Mesh && object.geometry.userData.creatureOwned) object.geometry.dispose()
  })
}

function getModel(genome: CreatureGenome): CreatureModel {
  const key = encodeCreature(genome)
  let model = models.get(key)
  if (model) { models.delete(key); models.set(key, model); return model }
  model = createModel(genome); models.set(key, model)
  if (models.size > MODEL_LIMIT) {
    const oldest = models.entries().next().value!
    models.delete(oldest[0]); disposeModel(oldest[1])
  }
  return model
}

function getStudio(): Studio | undefined {
  if (unavailable) return undefined
  if (studio) return studio
  try {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'low-power', preserveDrawingBuffer: true })
    renderer.setPixelRatio(1)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.12
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFShadowMap
    const scene = new THREE.Scene()
    scene.add(new THREE.HemisphereLight('#fff5e2', '#96a8a0', 2.1))
    const key = new THREE.DirectionalLight('#fff5e8', 3.2)
    key.position.set(-3, 5, 4); key.castShadow = true
    key.shadow.mapSize.set(512, 512); key.shadow.camera.left = -2.5; key.shadow.camera.right = 2.5
    key.shadow.camera.top = 3; key.shadow.camera.bottom = -2; key.shadow.normalBias = 0.025; key.shadow.bias = -0.0001; key.shadow.radius = 4
    scene.add(key)
    const fill = new THREE.DirectionalLight('#dfebff', 1.7); fill.position.set(3, 2, 2); scene.add(fill)
    const rim = new THREE.DirectionalLight('#fff0c6', 2); rim.position.set(0, 3, -3); scene.add(rim)
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.MeshStandardMaterial({ color: '#cfdbc7', roughness: 1 }))
    floor.rotation.x = -Math.PI / 2; floor.position.y = -0.907; floor.receiveShadow = true; scene.add(floor)
    const camera = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.1, 30)
    studio = { renderer, scene, camera, floor }
    renderer.domElement.addEventListener('webglcontextlost', (event) => { event.preventDefault(); unavailable = true; stills.clear() })
    return studio
  } catch { unavailable = true; return undefined }
}

/** Every portrait shares this single offscreen WebGL context; visible canvases are ordinary 2D. */
export function renderCreatureFrame(target: HTMLCanvasElement, genome: CreatureGenome, width: number, height: number, pose: CreaturePose): boolean {
  const environment = getStudio()
  if (!environment) return false
  try {
    const context = target.getContext('2d')
    if (!context) return false
    const sizeW = Math.max(48, Math.min(640, Math.round(width))), sizeH = Math.max(48, Math.min(640, Math.round(height)))
    const { renderer, camera, scene, floor } = environment
    const model = getModel(genome)
    if (environment.current !== model.group) {
      if (environment.current) scene.remove(environment.current)
      scene.add(model.group); environment.current = model.group
    }
    const time = pose.time ?? 0
    model.group.rotation.set(pose.pitch, pose.yaw + (time ? Math.sin(time * 0.65) * 0.055 : 0), time ? Math.sin(time * 0.9) * 0.009 : 0)
    model.group.position.y = time ? Math.sin(time * 1.45) * 0.018 : 0
    const blinkPhase = (time + genome.variant * 0.037) % 5.7
    const blink = time && blinkPhase < 0.15 ? Math.max(0.09, Math.abs(blinkPhase - 0.075) / 0.075) : 1
    for (const eye of model.eyes) eye.scale.y = blink
    const aspect = sizeW / sizeH
    const viewHeight = Math.max(model.height * 1.22, model.width / aspect * 1.19)
    camera.left = -viewHeight * aspect / 2; camera.right = viewHeight * aspect / 2
    camera.top = viewHeight / 2; camera.bottom = -viewHeight / 2
    camera.position.set(0, model.centerY + 0.6, 6)
    camera.lookAt(0, model.centerY - 0.025, 0); camera.updateProjectionMatrix()
    const background = new THREE.Color(CREATURE_COLORS[normalizeCreature(genome).color].body).lerp(new THREE.Color('#f4ead8'), 0.66)
    scene.background = background
    ;(floor.material as THREE.MeshStandardMaterial).color.copy(background)
    renderer.setSize(sizeW, sizeH, false)
    renderer.render(scene, camera)
    if (target.width !== sizeW) target.width = sizeW
    if (target.height !== sizeH) target.height = sizeH
    context.clearRect(0, 0, sizeW, sizeH)
    context.drawImage(renderer.domElement, 0, 0, sizeW, sizeH)
    return true
  } catch { unavailable = true; return false }
}

type StillJob = { target: HTMLCanvasElement; genome: CreatureGenome; width: number; height: number; done: (ok: boolean) => void; cancelled: boolean }
const jobs: StillJob[] = []
let scheduled = false
function processStills() {
  scheduled = false
  const started = performance.now()
  let rendered = 0
  while (jobs.length && rendered < 3 && performance.now() - started < 10) {
    const job = jobs.shift()!
    if (job.cancelled || !job.target.isConnected) continue
    const key = `${encodeCreature(job.genome)}:${job.width}:${job.height}`
    let image = stills.get(key)
    if (!image) {
      image = document.createElement('canvas')
      const ok = renderCreatureFrame(image, job.genome, job.width, job.height, { yaw: 0.17, pitch: -0.025 })
      if (!ok) { job.done(false); continue }
      stills.set(key, image)
      if (stills.size > STILL_LIMIT) stills.delete(stills.keys().next().value!)
      rendered++
    } else { stills.delete(key); stills.set(key, image) }
    const context = job.target.getContext('2d')
    if (context) { job.target.width = image.width; job.target.height = image.height; context.drawImage(image, 0, 0); job.done(true) }
    else job.done(false)
  }
  if (jobs.length) { scheduled = true; requestAnimationFrame(processStills) }
}

export function requestCreatureStill(target: HTMLCanvasElement, genome: CreatureGenome, width: number, height: number, done: (ok: boolean) => void): () => void {
  const job = { target, genome, width, height, done, cancelled: false }
  jobs.push(job)
  if (!scheduled) { scheduled = true; requestAnimationFrame(processStills) }
  return () => { job.cancelled = true }
}
