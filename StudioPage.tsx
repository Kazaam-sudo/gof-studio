import {
  useState,
  useEffect,
  useRef,
  useCallback,
  type CSSProperties,
} from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import useMediaQuery from './hooks/useMediaQuery'
import {
  poses, outfits, cameras, lighting, skin, video,
  checkConflicts,
  type PromptItem, type Category,
} from './data'

// ── Types ──
interface RefImage {
  id: string
  url: string
  key: string
  file?: File
}

type AspectRatio =
  | 'square_1_1'
  | 'portrait_2_3'
  | 'traditional_3_4'
  | 'social_story_9_16'
  | 'standard_3_2'
  | 'classic_4_3'
  | 'widescreen_16_9'
  | 'cinematic_21_9'

type TaskStatus = 'idle' | 'uploading' | 'generating' | 'polling' | 'completed' | 'failed'
type FreepikTransport = 'backend' | 'browser-direct'

interface GenerationResult {
  url: string
  savedUrl?: string
  savedId?: string
  seed?: number
}

interface GenerationContext {
  seed: number
  builderSelections: Record<Category, Set<string>>
  builderStyle: 'realism' | 'anime'
  aspectRatio: AspectRatio
  refSlots: Record<RefSlotKey, RefImage | null>
}

interface MultiShotResult {
  label: string
  taskId: string | null
  status: 'pending' | 'polling' | 'completed' | 'failed'
  url?: string
  savedUrl?: string
}

interface MultiShotTaskResult {
  index: number
  taskId: string | null
  error: string | null
}

// ── Constants ──
const LS_KEY = 'gof_freepik_key'
const FREEPIK_DIRECT_BASE = 'https://api.freepik.com/v1/ai/text-to-image/seedream-v4-5-edit'

const ASPECT_OPTIONS: { value: AspectRatio; label: string; icon: string }[] = [
  { value: 'square_1_1', label: '1:1', icon: '⬜' },
  { value: 'portrait_2_3', label: '2:3', icon: '▯' },
  { value: 'traditional_3_4', label: '3:4', icon: '▯' },
  { value: 'social_story_9_16', label: '9:16', icon: '▮' },
  { value: 'standard_3_2', label: '3:2', icon: '▬' },
  { value: 'classic_4_3', label: '4:3', icon: '▬' },
  { value: 'widescreen_16_9', label: '16:9', icon: '▬' },
  { value: 'cinematic_21_9', label: '21:9', icon: '━' },
]

// ── Prompt Builder Data ──
const BUILDER_CATS: { key: Category; label: string; items: PromptItem[] }[] = [
  { key: 'pose', label: 'Pose', items: poses },
  { key: 'outfit', label: 'Outfit', items: outfits },
  { key: 'cam', label: 'Camera', items: cameras },
  { key: 'light', label: 'Light', items: lighting },
  { key: 'skin', label: 'Skin', items: skin },
  { key: 'vid', label: 'Video', items: video },
]

const STYLE_FOOTERS = {
  realism: 'casual iPhone 15 Pro snapshot, natural phone camera quality, slight grain and lens flare, soft everyday lighting, realistic imperfections, authentic phone photo, no studio perfection, lived-in real-life feel',
  anime: 'anime illustration, cel shading, clean bold outlines, vibrant saturated colors, anime proportions, soft ambient occlusion, high quality anime art',
}

const MULTI_SHOT_STABILITY_TAIL = 'single person only, same woman identity as reference images, consistent face and body proportions, anatomically correct hands and fingers, no duplicate limbs, no extra people, no text, no letters, no logo, no watermark, no UI elements, no website screenshot style, no split screen, no collage, no frame or border, clean realistic details'

function buildMultiShotPrompt(basePrompt: string, shotPromptSuffix: string) {
  const parts = [
    'This is one frame from a multi-shot set of the same woman. Keep identity, body details, outfit logic, lighting mood, and environment consistent with the base prompt and references.',
    'The shot framing priority below is the highest-priority instruction for this image. If it conflicts with any camera, crop, angle, pose, or composition wording in the base prompt, follow the shot framing priority instead.',
    'Treat this as a fresh photo with a distinct composition, not as a crop of the same frame. Do not repeat the exact same pose/composition across all multi-shot outputs.',
    basePrompt.trim(),
    shotPromptSuffix.trim() ? `Shot framing priority: ${shotPromptSuffix.trim()}` : '',
    'Identity lock: preserve the same woman from references across all generated shots.',
    `Stability guardrails: ${MULTI_SHOT_STABILITY_TAIL}.`,
  ].filter(Boolean)
  return parts.join('\n\n')
}

// ── Pose position groups (mutually exclusive) ──
const POSE_GROUPS: { label: string; ids: Set<string> }[] = [
  { label: 'Standing', ids: new Set(['contrapposto', 'hip-pop-side', 'arms-crossed-under', 'hands-behind-head', 'back-view-glance', 'hand-on-neck', 'towel-drop', 'doorframe-lean', 'wall-lean-s-curve', 'one-leg-up-chair', 'standing-spread', 'phone-candid', 'turning-around', 'tip-toes-stretch', 'hands-on-hips']) },
  { label: 'Sitting', ids: new Set(['edge-of-bed', 'cross-legged-floor', 'legs-spread-v', 'window-sill', 'hug-knees', 'sitting-legs-open', 'desk-lean-forward', 'couch-sprawl', 'toilet-sit-candid', 'stool-perch']) },
  { label: 'Lying', ids: new Set(['flat-stretch-back', 'side-s-curve', 'prone-on-elbows', 'knees-up-together', 'frog-position', 'side-hug-pillow', 'spread-eagle', 'stomach-ass-up', 'legs-up-wall', 'twisted-torso', 'morning-stretch', 'reading-in-bed']) },
  { label: 'Kneeling', ids: new Set(['kneeling-offering', 'lean-back-kneel', 'all-fours', 'cat-stretch', 'kneeling-upright', 'beach-kneel', 'begging-position', 'kneeling-side-profile']) },
  { label: 'Active', ids: new Set(['deep-squat', 'cowgirl-riding', 'bridge-pose', 'partial-splits', 'arms-tied-above', 'looking-down-pov', 'hands-on-glass', 'shower-stand', 'bathtub-recline', 'mirror-selfie', 'bend-over-touch-toes', 'hands-behind-back', 'crawling-toward', 'legs-over-head', 'doggy-arch-deep', 'reverse-cowgirl', 'missionary-pov', 'side-plank-sexy']) },
]

function getPoseGroup(id: string): string | null {
  for (const g of POSE_GROUPS) {
    if (g.ids.has(id)) return g.label
  }
  return null
}

// ── Multi-Shot Presets (distinct photo types the model generates well) ──
const MULTI_SHOT_PRESETS: { label: string; labelRu: string; promptSuffix: string }[] = [
  {
    label: 'Face Portrait',
    labelRu: 'Портрет лицо',
    promptSuffix: 'create a true close portrait only: head and upper shoulders in frame, face fills most of the image, direct emphasis on eyes, lips, skin, and hair, eye-level camera, 85mm portrait lens look, soft background blur. Exclude breasts, torso below collarbone, hips, butt, thighs, knees, and feet from frame.',
  },
  {
    label: 'Upper Body',
    labelRu: 'По пояс',
    promptSuffix: 'create a waist-up portrait: head, shoulders, arms, and torso to the waist visible, balanced medium shot, camera at chest or eye level, 50mm natural portrait perspective, relaxed upper-body pose. Exclude thighs, knees, calves, feet, and any dominant butt-focused composition.',
  },
  {
    label: 'Full Body',
    labelRu: 'В полный рост',
    promptSuffix: 'create a true full-body photo: entire figure from head to toes fully visible with feet included and small margin around the body, clean centered composition, 35mm natural perspective. Do not crop the head, hands, hips, knees, or feet.',
  },
  {
    label: 'Back & Glance',
    labelRu: 'Спина + взгляд',
    promptSuffix: 'create a back-view beauty shot: rear three-quarter composition with the spine and back line clearly visible, head turned back over the shoulder toward camera, elegant back-focused framing, 50mm lens look. The over-shoulder glance must be clearly readable.',
  },
  {
    label: 'From Below',
    labelRu: 'Снизу вверх',
    promptSuffix: 'create a dramatic low-angle shot from near floor level looking upward, strong perspective distortion from camera height only, full figure or at least most of the body visible, face still readable, 24mm wide-angle look. Make the low-angle perspective obvious and intentional.',
  },
  {
    label: 'Mirror Selfie',
    labelRu: 'Селфи в зеркале',
    promptSuffix: 'create a genuine mirror selfie as a separate photo setup: the woman is intentionally posing for a mirror shot, smartphone clearly visible in hand, mirror edge visible, reflection-based composition, natural handheld framing, bathroom or bedroom mirror context. Do not reuse the exact previous pose; make it read unmistakably as a mirror selfie.',
  },
]

// ── Reference Image Slots ──
type RefSlotKey = 'general' | 'breasts' | 'vagina' | 'anus' | 'face'

const REF_SLOTS: { key: RefSlotKey; label: string; labelRu: string; icon: string; promptDesc: string }[] = [
  { key: 'general', label: 'General', labelRu: 'Общее', icon: '👤', promptDesc: 'body and appearance, replicate exactly' },
  { key: 'breasts', label: 'Breasts', labelRu: 'Грудь', icon: '🔵', promptDesc: 'breast shape' },
  { key: 'vagina', label: 'Vagina', labelRu: 'Вагина', icon: '🔻', promptDesc: 'vagina' },
  { key: 'anus', label: 'Anus', labelRu: 'Анус', icon: '🟤', promptDesc: 'anus' },
  { key: 'face', label: 'Face', labelRu: 'Лицо', icon: '😊', promptDesc: 'face and expression' },
]

const CAT_COLORS: Record<string, string> = {
  pose: '#10b981',
  outfit: '#8b5cf6',
  cam: '#3b82f6',
  light: '#f59e0b',
  skin: '#ec4899',
  vid: '#ef4444',
}

// ── Helpers ──
function authHeaders(token: string | null) {
  const h: Record<string, string> = { 'Content-Type': 'application/json' }
  if (token) h['Authorization'] = `Bearer ${token}`
  return h
}

function authOnlyHeaders(token: string | null) {
  const h: Record<string, string> = {}
  if (token) h['Authorization'] = `Bearer ${token}`
  return h
}

function freepikHeaders(token: string | null, freepikKey: string) {
  return {
    ...authHeaders(token),
    'x-freepik-key': freepikKey,
  }
}

function isFreepikIpBlockedError(payload: unknown) {
  if (!payload) return false
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload)
  return /ip has been blocked|blocked due to suspicious activity/i.test(text)
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onloadend = () => {
      const raw = String(reader.result || '')
      resolve(raw.replace(/^data:[^;]+;base64,/, ''))
    }
    reader.onerror = () => reject(new Error('Failed to convert blob to base64'))
    reader.readAsDataURL(blob)
  })
}

// ═══════════════════════════════════════════════════════════════════════════════
// MAIN COMPONENT
// ═══════════════════════════════════════════════════════════════════════════════
export default function StudioPage() {
  const token = null
  const isMobile = useMediaQuery('(max-width: 768px)')

  // API Key state
  const [apiKey, setApiKey] = useState(() => localStorage.getItem(LS_KEY) || '')
  const [keyInput, setKeyInput] = useState('')
  const [keySaving, setKeySaving] = useState(false)
  const [keyError, setKeyError] = useState('')
  const [quota, setQuota] = useState<number | null>(null)

  // Reference image slots
  const [refSlots, setRefSlots] = useState<Record<RefSlotKey, RefImage | null>>({
    general: null, breasts: null, vagina: null, anus: null, face: null,
  })
  const [uploadingSlot, setUploadingSlot] = useState<RefSlotKey | null>(null)
  const [draggingSlot, setDraggingSlot] = useState<RefSlotKey | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const activeSlotRef = useRef<RefSlotKey | null>(null)

  // Prompt
  const [prompt, setPrompt] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  // Prompt Builder
  const [builderOpen, setBuilderOpen] = useState(false)
  const [builderCat, setBuilderCat] = useState<Category>('pose')
  const [builderSelected, setBuilderSelected] = useState<Record<Category, Set<string>>>({
    pose: new Set(), outfit: new Set(), cam: new Set(), light: new Set(), skin: new Set(), vid: new Set(),
  })
  const [builderStyle, setBuilderStyle] = useState<'realism' | 'anime'>('realism')

  // AI Assistant
  const [assistOpen, setAssistOpen] = useState(false)
  const [assistMessages, setAssistMessages] = useState<{ role: 'user' | 'assistant'; text: string; applied?: boolean }[]>([])
  const [assistInput, setAssistInput] = useState('')
  const [assistLoading, setAssistLoading] = useState(false)
  const assistEndRef = useRef<HTMLDivElement>(null)


  // Settings
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('portrait_2_3')
  const [seed, setSeed] = useState('')
  const [safetyChecker, setSafetyChecker] = useState(false)

  // Generation state
  const [status, setStatus] = useState<TaskStatus>('idle')
  const [taskId, setTaskId] = useState<string | null>(null)
  const [result, setResult] = useState<GenerationResult | null>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  // Seed lock
  const [seedLocked, setSeedLocked] = useState(false)
  const usedSeedRef = useRef<number | null>(null)

  // Vary mode
  const [lastGenContext, setLastGenContext] = useState<GenerationContext | null>(null)
  const [varyMode, setVaryMode] = useState(false)

  // Multi-shot
  const [multiShotResults, setMultiShotResults] = useState<MultiShotResult[]>([])
  const [multiShotOpen, setMultiShotOpen] = useState(false)
  const [multiShotSeed, setMultiShotSeed] = useState<number | null>(null)
  const [multiShotGenerating, setMultiShotGenerating] = useState(false)
  const multiPollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const preferredTransport = 'backend' as FreepikTransport

  useEffect(() => {
    document.title = 'GateOF - Studio'
    // Fetch quota if key exists
    if (apiKey) {
      fetch('/api/studio/quota', {
        headers: { ...authHeaders(token), 'x-freepik-key': apiKey },
      }).then(r => r.json()).then(d => setQuota(d.remaining ?? null)).catch(() => {})
    }
    return () => {
      if (pollRef.current) clearInterval(pollRef.current)
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // ── API Key Management ──
  const hasKey = apiKey.length > 0

  const saveKey = async () => {
    const trimmed = keyInput.trim()
    if (!trimmed) return
    if (!trimmed.startsWith('FPSX')) {
      setKeyError('Key must start with FPSX')
      return
    }
    setKeySaving(true)
    setKeyError('')
    try {
      // Save to localStorage
      localStorage.setItem(LS_KEY, trimmed)
      setApiKey(trimmed)
      // Backup to server + get quota
      const resp = await fetch('/api/studio/key', {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({ key: trimmed }),
      })
      const data = await resp.json()
      if (data.remaining != null) setQuota(data.remaining)
      setKeyInput('')
    } catch {
      setKeyError('Failed to save key')
    } finally {
      setKeySaving(false)
    }
  }

  const clearKey = () => {
    localStorage.removeItem(LS_KEY)
    setApiKey('')
    setKeyInput('')
  }

  // ── Reference Slot Upload ──
  const uploadToSlot = (slotKey: RefSlotKey) => {
    activeSlotRef.current = slotKey
    fileInputRef.current?.click()
  }

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files
    const slot = activeSlotRef.current
    if (!files || files.length === 0 || !slot) return

    setUploadingSlot(slot)
    const file = files[0]
    try {
      const formData = new FormData()
      formData.append('image', file)
      const res = await fetch('/api/studio/upload-ref', {
        method: 'POST',
        headers: authOnlyHeaders(token),
        body: formData,
      })
      if (res.ok) {
        const data = await res.json()
        setRefSlots(prev => ({ ...prev, [slot]: { id: data.id, url: data.url, key: data.key, file } }))
      }
    } catch { /* skip */ }
    setUploadingSlot(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
    activeSlotRef.current = null
  }

  const uploadFileToSlot = async (slotKey: RefSlotKey, file: File) => {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return
    setUploadingSlot(slotKey)
    try {
      const formData = new FormData()
      formData.append('image', file)
      const res = await fetch('/api/studio/upload-ref', {
        method: 'POST',
        headers: authOnlyHeaders(token),
        body: formData,
      })
      if (res.ok) {
        const data = await res.json()
        setRefSlots(prev => ({ ...prev, [slotKey]: { id: data.id, url: data.url, key: data.key, file } }))
      }
    } catch { /* skip */ }
    setUploadingSlot(null)
  }

  const clearSlot = async (slotKey: RefSlotKey) => {
    const img = refSlots[slotKey]
    setRefSlots(prev => ({ ...prev, [slotKey]: null }))
    if (img) {
      try {
        await fetch(`/api/studio/ref/${img.id}`, { method: 'DELETE', headers: authHeaders(token) })
      } catch { /* best effort */ }
    }
  }

  // ── Active refs helper ──
  const getActiveRefs = useCallback(() => {
    return REF_SLOTS.filter(s => refSlots[s.key] !== null).map(s => ({
      slot: s,
      image: refSlots[s.key]!,
    }))
  }, [refSlots])

  const activeRefCount = REF_SLOTS.filter(s => refSlots[s.key] !== null).length

  const getDirectReferenceImages = useCallback(async () => {
    const activeRefs = getActiveRefs()
    return Promise.all(activeRefs.map(async ({ image }) => {
      if (image.file) {
        return blobToBase64(image.file)
      }
      if (image.url.startsWith('data:')) {
        return image.url.replace(/^data:[^;]+;base64,/, '')
      }
      if (!image.url.startsWith('http')) {
        return image.url
      }
      const resp = await fetch(image.url)
      if (!resp.ok) {
        throw new Error(`Reference download failed (${resp.status})`)
      }
      const blob = await resp.blob()
      return blobToBase64(blob)
    }))
  }, [getActiveRefs])

  // ── Prompt Processing (append reference guide) ──
  const buildFinalPrompt = useCallback((raw: string): { prompt: string; refUrls: string[] } => {
    const active = REF_SLOTS.filter(s => refSlots[s.key] !== null)
    if (active.length === 0) return { prompt: raw, refUrls: [] }

    const refUrls = active.map(s => refSlots[s.key]!.url)
    const guide = active.map((s, i) =>
      `Image ${i + 1} is the reference for ${s.promptDesc}`
    ).join('. ')

    return { prompt: `${raw}\n\nReference guide: ${guide}.`, refUrls }
  }, [refSlots])

  // ── Prompt Builder ──
  // We track all known builder-generated prompt texts so we can strip them
  // when rebuilding, preserving any user-typed text (like @img tags).
  const prevBuilderTextRef = useRef('')

  const buildBuilderText = useCallback((
    sel: Record<Category, Set<string>>,
    style: 'realism' | 'anime',
    includeCats?: Category[]
  ) => {
    const includeSet = includeCats ? new Set(includeCats) : null
    const parts: string[] = []
    for (const { key, items } of BUILDER_CATS) {
      if (includeSet && !includeSet.has(key)) continue
      for (const id of sel[key]) {
        const item = items.find(i => i.id === id)
        if (item) parts.push(item.prompt)
      }
    }
    if (parts.length > 0) parts.push(STYLE_FOOTERS[style])
    return parts.join('\n\n')
  }, [])

  const applyBuilderToPrompt = useCallback((sel: Record<Category, Set<string>>, style: 'realism' | 'anime') => {
    const newBuilderText = buildBuilderText(sel, style)
    setPrompt(prev => {
      const oldBuilderText = prevBuilderTextRef.current
      // Strip old builder text from current prompt to get user-only text
      let userText = prev
      if (oldBuilderText && prev.includes(oldBuilderText)) {
        userText = prev.replace(oldBuilderText, '').replace(/^\n+|\n+$/g, '')
      }
      prevBuilderTextRef.current = newBuilderText
      // Combine: builder part first, then user text
      if (!newBuilderText && !userText) return ''
      if (!newBuilderText) return userText
      if (!userText) return newBuilderText
      return newBuilderText + '\n\n' + userText
    })
  }, [buildBuilderText])

  const stripBuilderFromPrompt = useCallback((rawPrompt: string) => {
    const oldBuilderText = prevBuilderTextRef.current
    if (oldBuilderText && rawPrompt.includes(oldBuilderText)) {
      return rawPrompt.replace(oldBuilderText, '').replace(/^\n+|\n+$/g, '')
    }
    return rawPrompt.trim()
  }, [])

  const toggleBuilderItem = (cat: Category, id: string) => {
    setBuilderSelected(prev => {
      const next = { ...prev }
      const s = new Set(prev[cat])
      if (s.has(id)) s.delete(id); else s.add(id)
      next[cat] = s
      applyBuilderToPrompt(next, builderStyle)
      return next
    })
  }

  const builderTotalSelected = Object.values(builderSelected).reduce((sum, s) => sum + s.size, 0)

  // Conflict detection
  const builderConflicts = (() => {
    const asArrays: Record<Category, string[]> = {
      pose: Array.from(builderSelected.pose),
      outfit: Array.from(builderSelected.outfit),
      cam: Array.from(builderSelected.cam),
      light: Array.from(builderSelected.light),
      skin: Array.from(builderSelected.skin),
      vid: Array.from(builderSelected.vid),
    }
    return checkConflicts(asArrays)
  })()

  const clearBuilder = () => {
    const empty = {
      pose: new Set<string>(), outfit: new Set<string>(), cam: new Set<string>(),
      light: new Set<string>(), skin: new Set<string>(), vid: new Set<string>(),
    }
    setBuilderSelected(empty)
    // Strip builder text, keep user text
    setPrompt(prev => {
      const oldBuilderText = prevBuilderTextRef.current
      if (oldBuilderText && prev.includes(oldBuilderText)) {
        const userText = prev.replace(oldBuilderText, '').replace(/^\n+|\n+$/g, '')
        prevBuilderTextRef.current = ''
        return userText
      }
      prevBuilderTextRef.current = ''
      return prev
    })
  }

  // When style changes, rebuild prompt
  const handleStyleToggle = () => {
    const nextStyle = builderStyle === 'realism' ? 'anime' : 'realism'
    setBuilderStyle(nextStyle)
    if (builderTotalSelected > 0) {
      applyBuilderToPrompt(builderSelected, nextStyle)
    }
  }


  // ── AI Assistant ──
  const sendAssistMessage = async (text: string) => {
    if (!text.trim() || assistLoading) return
    const userMsg = { role: 'user' as const, text: text.trim() }
    setAssistMessages(prev => [...prev, userMsg])
    setAssistInput('')
    setAssistLoading(true)

    try {
      const res = await fetch('/api/studio/assist', {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({
          message: text.trim(),
          history: assistMessages.map(m => ({ role: m.role, content: m.text })),
          context: {
            prompt,
            selectedCategories: Object.fromEntries(
              BUILDER_CATS.map(c => [c.key, Array.from(builderSelected[c.key])])
            ),
            style: builderStyle,
            refsCount: activeRefCount,
          },
        }),
      })
      const data = await res.json()
      setAssistMessages(prev => [...prev, { role: 'assistant', text: data.reply || data.error || 'No response' }])
    } catch {
      setAssistMessages(prev => [...prev, { role: 'assistant', text: '(network error)' }])
    } finally {
      setAssistLoading(false)
    }
  }

  // Scroll to bottom of assistant chat on new messages
  useEffect(() => {
    assistEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [assistMessages, assistLoading])

  // Extract code block from assistant message and append to prompt
  const applyCodeBlock = (msgIndex: number) => {
    const msg = assistMessages[msgIndex]
    if (!msg || msg.applied) return
    const match = msg.text.match(/```[\s\S]*?\n([\s\S]*?)```/)
    if (match) {
      const code = match[1].trim()
      setPrompt(prev => prev ? prev + '\n\n' + code : code)
      setAssistMessages(prev => prev.map((m, i) => i === msgIndex ? { ...m, applied: true } : m))
    }
  }

  // ── Generate ──
  const generate = async () => {
    if (!apiKey) { setError('Set your Freepik API key first'); return }
    if (!prompt.trim()) { setError('Enter a prompt'); return }
    if (activeRefCount === 0) { setError('Upload at least 1 reference image'); return }

    setError('')
    setResult(null)
    setStatus('generating')

    try {
      const { prompt: finalPrompt, refUrls } = buildFinalPrompt(prompt)
      const parsedSeed = seed.trim() ? parseInt(seed.trim(), 10) : null
      const usedSeed = (parsedSeed != null && Number.isFinite(parsedSeed))
        ? parsedSeed
        : Math.floor(Math.random() * 4294967295)
      const referenceImages = preferredTransport === 'browser-direct'
        ? await getDirectReferenceImages()
        : refUrls

      const body = {
        prompt: finalPrompt,
        reference_images: referenceImages,
        aspect_ratio: aspectRatio,
        enable_safety_checker: safetyChecker,
        seed: usedSeed,
      }

      const res = preferredTransport === 'browser-direct'
        ? await fetch(FREEPIK_DIRECT_BASE, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-freepik-api-key': apiKey,
            },
            body: JSON.stringify(body),
          })
        : await fetch('/api/studio/generate', {
            method: 'POST',
            headers: freepikHeaders(token, apiKey),
            body: JSON.stringify(body),
          })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.message || data?.error || data?.detail || 'Generation failed')
        setStatus('failed')
        return
      }

      const resolvedSeed = data?.seed ?? usedSeed
      usedSeedRef.current = resolvedSeed
      if (data?.remaining != null) setQuota(data.remaining)
      if (seedLocked) setSeed(String(resolvedSeed))
      const tid = data?.data?.task_id
      if (!tid) {
        setError('No task_id returned')
        setStatus('failed')
        return
      }

      setTaskId(tid)
      setStatus('polling')
      startPolling(tid, preferredTransport)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error')
      setStatus('failed')
    }
  }

  const startPolling = (tid: string, transport: FreepikTransport = 'backend') => {
    if (pollRef.current) clearInterval(pollRef.current)

    let attempts = 0
    const maxAttempts = 60 // 5 minutes max

    pollRef.current = setInterval(async () => {
      attempts++
      if (attempts > maxAttempts) {
        clearInterval(pollRef.current!)
        pollRef.current = null
        setError('Generation timed out')
        setStatus('failed')
        return
      }

      try {
        const res = transport === 'browser-direct'
          ? await fetch(`${FREEPIK_DIRECT_BASE}/${tid}`, {
            headers: { 'x-freepik-api-key': apiKey },
          })
          : await fetch(`/api/studio/task/${tid}`, {
            headers: freepikHeaders(token, apiKey),
          })
        const data = await res.json()
        if (!res.ok) {
          if (res.status === 403 && isFreepikIpBlockedError(data)) {
            clearInterval(pollRef.current!)
            pollRef.current = null
            setError('Freepik blocked request IP. Polling stopped.')
            setStatus('failed')
            return
          }
          return
        }
        const taskData = data?.data || data

        if (taskData.status === 'COMPLETED') {
          clearInterval(pollRef.current!)
          pollRef.current = null
          const imageUrl = taskData.generated?.[0]
          if (imageUrl) {
            const genSeed = usedSeedRef.current ?? undefined
            setResult({
              url: imageUrl,
              seed: genSeed,
              ...(transport === 'backend' && data?._saved?.[0]
                ? { savedUrl: data._saved[0].url, savedId: data._saved[0].id }
                : {}),
            })
            setStatus('completed')
            // Save generation context for Vary
            if (genSeed != null) {
              setLastGenContext({
                seed: genSeed,
                builderSelections: Object.fromEntries(
                  Object.entries(builderSelected).map(([k, v]) => [k, new Set(v)])
                ) as Record<Category, Set<string>>,
                builderStyle,
                aspectRatio,
                refSlots: { ...refSlots },
              })
            }
          } else {
            setError('No image in result')
            setStatus('failed')
          }
        } else if (taskData.status === 'FAILED') {
          clearInterval(pollRef.current!)
          pollRef.current = null
          setError('Generation failed on Freepik side')
          setStatus('failed')
        }
      } catch {
        // keep polling on network errors
      }
    }, 5000)
  }

  // ── Save Result to R2 ──
  const saveResult = async () => {
    if (!result?.url) return
    setSaving(true)
    try {
      const res = await fetch('/api/studio/save', {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({ imageUrl: result.url }),
      })
      const data = await res.json()
      if (res.ok) {
        setResult(prev => prev ? { ...prev, savedUrl: data.url, savedId: data.id } : prev)
      }
    } catch {
      // ignore
    } finally {
      setSaving(false)
    }
  }

  // ── Use Result as Reference (goes to General slot) ──
  const useAsReference = () => {
    if (!result) return
    const url = result.savedUrl || result.url
    const id = result.savedId || crypto.randomUUID()
    setRefSlots(prev => ({ ...prev, general: { id, url, key: '' } }))
  }

  // ── Vary ──
  const handleVary = () => {
    if (!lastGenContext) return
    setSeedLocked(true)
    setSeed(String(lastGenContext.seed))
    setBuilderSelected(
      Object.fromEntries(
        Object.entries(lastGenContext.builderSelections).map(([k, v]) => [k, new Set(v)])
      ) as Record<Category, Set<string>>
    )
    setBuilderStyle(lastGenContext.builderStyle)
    setAspectRatio(lastGenContext.aspectRatio)
    setRefSlots({ ...lastGenContext.refSlots })
    setBuilderOpen(true)
    setVaryMode(true)
  }

  const exitVary = () => {
    setSeedLocked(false)
    setSeed('')
    setVaryMode(false)
  }

  // ── Multi-Shot ──
  const generateMultiShot = async () => {
    if (!apiKey) { setError('Set your Freepik API key first'); return }
    if (!prompt.trim()) { setError('Enter a prompt'); return }
    if (activeRefCount === 0) { setError('Upload at least 1 reference image'); return }

    setError('')
    setMultiShotGenerating(true)
    setMultiShotOpen(true)
    setMultiShotResults(MULTI_SHOT_PRESETS.map(p => ({
      label: p.labelRu,
      taskId: null,
      status: 'pending',
    })))

    // Multi-shot works best when camera instructions come only from shot presets.
    // We keep Prompt Builder text, but drop selected Camera items to avoid conflicts.
    const userTextOnly = stripBuilderFromPrompt(prompt)
    const builderNoCamera = buildBuilderText(
      builderSelected,
      builderStyle,
      ['pose', 'outfit', 'light', 'skin', 'vid']
    )
    const multiBasePrompt = [builderNoCamera, userTextOnly].filter(Boolean).join('\n\n') || prompt
    const { prompt: finalPrompt, refUrls } = buildFinalPrompt(multiBasePrompt)
    const lockedSeed = seedLocked && seed ? parseInt(seed, 10) : null
    const seedFromLastSingle = usedSeedRef.current
    const stickySeed = (lockedSeed != null && Number.isFinite(lockedSeed))
      ? lockedSeed
      : seedFromLastSingle ?? undefined
    const usedMultiSeed = stickySeed ?? Math.floor(Math.random() * 4294967295)

    try {
      const referenceImages = preferredTransport === 'browser-direct'
        ? await getDirectReferenceImages()
        : refUrls
      const taskIds: MultiShotTaskResult[] = preferredTransport === 'browser-direct'
        ? await (async () => {
            const shotRequests = await Promise.allSettled(
              MULTI_SHOT_PRESETS.map(async (preset) => {
                const body = {
                  prompt: buildMultiShotPrompt(finalPrompt, preset.promptSuffix),
                  reference_images: referenceImages,
                  aspect_ratio: aspectRatio,
                  seed: usedMultiSeed,
                  enable_safety_checker: safetyChecker,
                }
                const res = await fetch(FREEPIK_DIRECT_BASE, {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    'x-freepik-api-key': apiKey,
                  },
                  body: JSON.stringify(body),
                })
                const payload = await res.json()
                if (!res.ok) {
                  throw new Error(payload?.message || payload?.detail || payload?.error || `HTTP ${res.status}`)
                }
                return payload
              })
            )

            return shotRequests.map((r, i) => {
              if (r.status === 'rejected') {
                return { index: i, taskId: null, error: r.reason?.message || 'request failed' }
              }
              return {
                index: i,
                taskId: r.value?.data?.task_id || null,
                error: r.value?.data?.task_id ? null : 'No task_id',
              }
            })
          })()
        : await (async () => {
            const res = await fetch('/api/studio/multi-shot', {
              method: 'POST',
              headers: freepikHeaders(token, apiKey),
              body: JSON.stringify({
                basePrompt: finalPrompt,
                reference_images: referenceImages,
                aspect_ratio: aspectRatio,
                seed: usedMultiSeed,
                shots: MULTI_SHOT_PRESETS.map((preset) => ({
                  label: preset.label,
                  promptSuffix: preset.promptSuffix,
                })),
                enable_safety_checker: safetyChecker,
              }),
            })
            const payload = await res.json()
            if (!res.ok) {
              throw new Error(payload?.message || payload?.detail || payload?.error || `HTTP ${res.status}`)
            }
            if (payload?.remaining != null) setQuota(payload.remaining)
            return Array.isArray(payload?.taskIds) ? payload.taskIds as MultiShotTaskResult[] : []
          })()

      setMultiShotSeed(usedMultiSeed)
      const updatedResults = MULTI_SHOT_PRESETS.map((p, i) => ({
        label: p.labelRu,
        taskId: taskIds[i]?.taskId || null,
        status: (taskIds[i]?.taskId ? 'polling' : 'failed') as 'polling' | 'failed',
      }))
      setMultiShotResults(updatedResults)
      const readyTaskIds = updatedResults.filter(r => r.taskId).map(r => r.taskId!)
      if (readyTaskIds.length === 0) {
        setError(taskIds.find(t => t.error)?.error || 'Multi-shot failed')
        setMultiShotGenerating(false)
        return
      }
      startMultiPoll(readyTaskIds, preferredTransport)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error')
      setMultiShotGenerating(false)
    }
  }

  const startMultiPoll = (taskIds: string[], transport: FreepikTransport = 'backend') => {
    if (multiPollRef.current) clearInterval(multiPollRef.current)
    const pending = new Set(taskIds)
    let attempts = 0

    multiPollRef.current = setInterval(async () => {
      attempts++
      if (attempts > 60 || pending.size === 0) {
        clearInterval(multiPollRef.current!)
        multiPollRef.current = null
        setMultiShotGenerating(false)
        return
      }

      for (const tid of Array.from(pending)) {
        try {
          const res = transport === 'browser-direct'
            ? await fetch(`${FREEPIK_DIRECT_BASE}/${tid}`, {
              headers: { 'x-freepik-api-key': apiKey },
            })
          : await fetch(`/api/studio/task/${tid}`, {
            headers: freepikHeaders(token, apiKey),
          })
          const data = await res.json()
          if (!res.ok) {
            if (res.status === 403 && isFreepikIpBlockedError(data)) {
              clearInterval(multiPollRef.current!)
              multiPollRef.current = null
              setMultiShotGenerating(false)
              setError('Freepik blocked request IP. Multi-shot polling stopped.')
              setMultiShotResults(prev =>
                prev.map(x =>
                  x.status === 'pending' || x.status === 'polling'
                    ? { ...x, status: 'failed' as const }
                    : x
                )
              )
              return
            }
            continue
          }
          const taskData = data?.data || data

          if (taskData.status === 'COMPLETED') {
            pending.delete(tid)
            const url = taskData.generated?.[0]
            setMultiShotResults(p =>
              p.map(x => x.taskId === tid ? {
                ...x,
                status: 'completed' as const,
                url,
                ...(transport === 'backend' && data?._saved?.[0]
                  ? { savedUrl: data._saved[0].url }
                  : {}),
              } : x)
            )
          } else if (taskData.status === 'FAILED') {
            pending.delete(tid)
            setMultiShotResults(p =>
              p.map(x => x.taskId === tid ? { ...x, status: 'failed' as const } : x)
            )
          }
        } catch { /* keep polling */ }
      }

      if (pending.size === 0) {
        clearInterval(multiPollRef.current!)
        multiPollRef.current = null
        setMultiShotGenerating(false)
      }
    }, 5000)
  }

  const saveMultiShot = async (index: number) => {
    const r = multiShotResults[index]
    if (!r?.url || r.savedUrl) return
    try {
      const res = await fetch('/api/studio/save', {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({ imageUrl: r.url }),
      })
      const data = await res.json()
      if (res.ok) {
        setMultiShotResults(prev =>
          prev.map((x, i) => i === index ? { ...x, savedUrl: data.url } : x)
        )
      }
    } catch { /* ignore */ }
  }

  const saveAllMultiShot = async () => {
    for (let i = 0; i < multiShotResults.length; i++) {
      if (multiShotResults[i].status === 'completed' && !multiShotResults[i].savedUrl) {
        await saveMultiShot(i)
      }
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // RENDER
  // ═══════════════════════════════════════════════════════════════════════════
  if (!hasKey) {
    return (
      <>
        <div style={centerStyle}>
          <KeySetup
            keyInput={keyInput}
            setKeyInput={setKeyInput}
            onSave={saveKey}
            saving={keySaving}
            error={keyError}
            mobile={isMobile}
          />
        </div>
      </>
    )
  }

  return (
    <>
      <div style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}>
        {/* Header */}
        <div style={{
          padding: isMobile ? '12px 16px' : '16px 24px',
          borderBottom: '1px solid var(--glass-border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexShrink: 0,
        }}>
          <div>
            <h1 style={{ fontSize: isMobile ? 18 : 22, fontWeight: 700 }}>
              Studio
            </h1>
            <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
              Seedream 4.5 Edit — AI Image Generation
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {quota !== null && (
              <span style={{
                fontSize: 12,
                fontFamily: 'var(--mono)',
                fontWeight: 700,
                color: quota <= 10 ? 'var(--danger)' : quota <= 30 ? 'var(--warning)' : 'var(--accent)',
              }}>
                {quota} gen
              </span>
            )}
            <button onClick={clearKey} style={linkBtnStyle} title="Change API Key">
              <span style={{ fontSize: 11, fontFamily: 'var(--mono)' }}>
                {apiKey.slice(0, 8)}...
              </span>
            </button>
          </div>
        </div>

        {/* Main Content */}
        <div style={{
          flex: 1,
          overflow: 'auto',
          padding: isMobile ? 12 : 24,
          display: 'flex',
          flexDirection: isMobile ? 'column' : 'row',
          gap: isMobile ? 16 : 24,
        }}>
          {/* Left Column: Refs + Prompt + Settings */}
          <div style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
            minWidth: 0,
          }}>
            {/* Reference Image Slots */}
            <Section title={`References (${activeRefCount}/5)`}>
              <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(5, 1fr)',
                gap: 8,
              }}>
                {REF_SLOTS.map(slot => {
                  const img = refSlots[slot.key]
                  const isUploading = uploadingSlot === slot.key
                  return (
                    <div key={slot.key} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <div
                        onClick={() => !img && !isUploading && uploadToSlot(slot.key)}
                        onDragOver={e => { e.preventDefault(); setDraggingSlot(slot.key) }}
                        onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDraggingSlot(null) }}
                        onDrop={e => {
                          e.preventDefault()
                          setDraggingSlot(null)
                          const file = e.dataTransfer.files[0]
                          if (file) uploadFileToSlot(slot.key, file)
                        }}
                        style={{
                          aspectRatio: '3/4',
                          borderRadius: 'var(--radius-sm)',
                          border: `1px solid ${draggingSlot === slot.key ? 'var(--accent)' : img ? 'rgba(16,185,129,0.3)' : 'var(--glass-border)'}`,
                          background: draggingSlot === slot.key ? 'rgba(16,185,129,0.08)' : img ? 'transparent' : 'rgba(0,0,0,0.2)',
                          cursor: img ? 'default' : 'pointer',
                          overflow: 'hidden',
                          position: 'relative' as const,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          transition: 'all 0.15s',
                        }}
                      >
                        {img ? (
                          <>
                            <img src={img.url} alt={slot.label} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                            <button
                              onClick={e => { e.stopPropagation(); clearSlot(slot.key) }}
                              style={{
                                position: 'absolute',
                                top: 2,
                                right: 2,
                                width: 16,
                                height: 16,
                                borderRadius: '50%',
                                border: 'none',
                                background: 'rgba(239,68,68,0.85)',
                                color: '#fff',
                                fontSize: 10,
                                cursor: 'pointer',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                lineHeight: 1,
                              }}
                            >
                              x
                            </button>
                          </>
                        ) : isUploading ? (
                          <PulsingDot />
                        ) : (
                          <span style={{ fontSize: 20, opacity: 0.3 }}>{slot.icon}</span>
                        )}
                      </div>
                      <span style={{
                        fontSize: 9,
                        fontFamily: 'var(--mono)',
                        fontWeight: 600,
                        color: img ? 'var(--accent)' : 'var(--text-muted)',
                        textAlign: 'center',
                        textTransform: 'uppercase' as const,
                        letterSpacing: '0.03em',
                      }}>
                        {slot.labelRu}
                      </span>
                    </div>
                  )
                })}
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handleFileSelect}
                style={{ display: 'none' }}
              />
            </Section>

            {/* Compact Prompt Builder */}
            <Section title={`Prompt Builder ${builderTotalSelected > 0 ? `(${builderTotalSelected})` : ''}`}>
              {/* Category Tabs + Style + Clear */}
              <div style={{ display: 'flex', gap: 4, marginBottom: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                {BUILDER_CATS.map(cat => {
                  const count = builderSelected[cat.key].size
                  const active = builderCat === cat.key && builderOpen
                  return (
                    <button
                      key={cat.key}
                      onClick={() => { setBuilderCat(cat.key); setBuilderOpen(true) }}
                      style={{
                        padding: '5px 10px',
                        borderRadius: 6,
                        border: `1px solid ${active ? CAT_COLORS[cat.key] + '66' : 'var(--glass-border)'}`,
                        background: active ? CAT_COLORS[cat.key] + '18' : 'transparent',
                        color: active ? CAT_COLORS[cat.key] : 'var(--text-dim)',
                        fontSize: 11,
                        fontFamily: 'var(--mono)',
                        fontWeight: 600,
                        cursor: 'pointer',
                        transition: 'all 0.15s',
                        position: 'relative' as const,
                      }}
                    >
                      {cat.label}
                      {count > 0 && (
                        <span style={{
                          position: 'absolute',
                          top: -5,
                          right: -5,
                          width: 16,
                          height: 16,
                          borderRadius: '50%',
                          background: CAT_COLORS[cat.key],
                          color: '#fff',
                          fontSize: 9,
                          fontWeight: 700,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}>
                          {count}
                        </span>
                      )}
                    </button>
                  )
                })}
                {/* Clear button */}
                {builderTotalSelected > 0 && (
                  <button onClick={clearBuilder} style={{ ...chipStyle, fontSize: 10, color: 'var(--danger)', borderColor: 'rgba(239,68,68,0.25)' }}>
                    Clear
                  </button>
                )}
              </div>

              {/* Items Grid (collapsible) */}
              <AnimatePresence>
                {builderOpen && (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.2 }}
                    style={{ overflow: 'hidden' }}
                  >
                    <div style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 5,
                      maxHeight: 200,
                      overflowY: 'auto',
                      padding: '8px 0',
                      marginBottom: 8,
                    }}>
                      {(() => {
                        // For poses: find the active group to disable others
                        let activePoseGroup: string | null = null
                        if (builderCat === 'pose') {
                          for (const id of builderSelected.pose) {
                            activePoseGroup = getPoseGroup(id)
                            if (activePoseGroup) break
                          }
                        }
                        // For video: max 1
                        const hasVideo = builderSelected.vid.size > 0

                        return BUILDER_CATS.find(c => c.key === builderCat)?.items.map(item => {
                          const selected = builderSelected[builderCat].has(item.id)
                          // Disable logic
                          let disabled = false
                          if (builderCat === 'pose' && activePoseGroup && !selected) {
                            const itemGroup = getPoseGroup(item.id)
                            if (itemGroup && itemGroup !== activePoseGroup) disabled = true
                          }
                          if (builderCat === 'vid' && hasVideo && !selected) disabled = true

                          return (
                            <button
                              key={item.id}
                              onClick={() => !disabled && toggleBuilderItem(builderCat, item.id)}
                              style={{
                                padding: '4px 9px',
                                borderRadius: 5,
                                border: `1px solid ${selected ? CAT_COLORS[builderCat] + '55' : 'var(--glass-border)'}`,
                                background: selected ? CAT_COLORS[builderCat] + '18' : 'transparent',
                                color: disabled ? 'var(--text-muted)' : selected ? CAT_COLORS[builderCat] : 'var(--text-dim)',
                                fontSize: 11,
                                cursor: disabled ? 'not-allowed' : 'pointer',
                                opacity: disabled ? 0.35 : 1,
                                transition: 'all 0.12s',
                                fontFamily: 'var(--font)',
                                fontWeight: selected ? 600 : 400,
                                whiteSpace: 'nowrap',
                              }}
                              title={disabled ? 'Conflicts with current selection' : item.prompt.slice(0, 80) + '...'}
                            >
                              {item.nameRu}
                            </button>
                          )
                        })
                      })()}
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                      <button onClick={() => setBuilderOpen(false)} style={{ ...chipStyle, fontSize: 11 }}>
                        Collapse
                      </button>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Conflict warnings */}
              {builderConflicts.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 8 }}>
                  {builderConflicts.map((msg: string, i: number) => (
                    <div key={i} style={{
                      padding: '6px 10px',
                      borderRadius: 6,
                      border: '1px solid rgba(245,158,11,0.25)',
                      background: 'rgba(245,158,11,0.06)',
                      color: '#f59e0b',
                      fontSize: 11,
                      lineHeight: 1.5,
                    }}>
                      ⚠ {msg}
                    </div>
                  ))}
                </div>
              )}

              {/* Selected items summary (when collapsed) */}
              {!builderOpen && builderTotalSelected > 0 && (
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  {BUILDER_CATS.map(cat =>
                    Array.from(builderSelected[cat.key]).map(id => {
                      const item = cat.items.find(i => i.id === id)
                      if (!item) return null
                      return (
                        <span
                          key={id}
                          onClick={() => toggleBuilderItem(cat.key, id)}
                          style={{
                            padding: '2px 7px',
                            borderRadius: 4,
                            background: CAT_COLORS[cat.key] + '15',
                            border: `1px solid ${CAT_COLORS[cat.key]}33`,
                            color: CAT_COLORS[cat.key],
                            fontSize: 10,
                            fontWeight: 500,
                            cursor: 'pointer',
                          }}
                          title="Click to remove"
                        >
                          {item.nameRu} x
                        </span>
                      )
                    })
                  )}
                </div>
              )}
            </Section>

            {/* Prompt Editor */}
            <Section title="Prompt">
              <div style={{ position: 'relative' }}>
                <textarea
                  ref={textareaRef}
                  value={prompt}
                  onChange={e => setPrompt(e.target.value)}
                  onScroll={e => {
                    const overlay = e.currentTarget.nextElementSibling as HTMLElement | null
                    if (overlay) overlay.scrollTop = e.currentTarget.scrollTop
                  }}
                  placeholder="Select items from Prompt Builder above — prompt builds automatically. References are mapped to slots automatically."
                  style={{
                    ...textareaStyle,
                    minHeight: isMobile ? 120 : 180,
                    maxHeight: 300,
                    caretColor: 'var(--accent)',
                    color: builderTotalSelected > 0 ? 'transparent' : 'var(--text)',
                    position: 'relative',
                    zIndex: 2,
                    resize: 'none',
                  }}
                />
                {/* Highlight overlay */}
                {prompt && builderTotalSelected > 0 && (
                  <div
                    aria-hidden
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      right: 0,
                      bottom: 0,
                      padding: '8px 12px',
                      fontFamily: 'var(--mono)',
                      fontSize: 12,
                      lineHeight: 1.6,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      overflow: 'hidden',
                      pointerEvents: 'none',
                      zIndex: 1,
                      border: '1px solid transparent',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    <HighlightedPrompt text={prompt} selections={builderSelected} />
                  </div>
                )}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
                {prompt.length} chars ~ {Math.ceil(prompt.length / 3.5)} tokens
              </div>
            </Section>

            {/* AI Assistant */}
            <div style={glassCardStyle}>
              <button
                onClick={() => setAssistOpen(!assistOpen)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  color: assistOpen ? 'var(--accent)' : 'var(--text-dim)',
                  fontSize: 12,
                  fontWeight: 600,
                  fontFamily: 'var(--mono)',
                  textTransform: 'uppercase' as const,
                  letterSpacing: '0.05em',
                  padding: 0,
                  width: '100%',
                  transition: 'color 0.15s',
                }}
              >
                <span style={{ fontSize: 14 }}>&#10024;</span>
                AI Assistant
                <span style={{ marginLeft: 'auto', fontSize: 10, color: 'var(--text-muted)' }}>
                  {assistOpen ? '▴' : '▾'}
                </span>
              </button>
              <AnimatePresence>
                {assistOpen && (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.2 }}
                    style={{ overflow: 'hidden' }}
                  >
                    <div style={{ marginTop: 12 }}>
                      {/* Messages area */}
                      <div style={{
                        maxHeight: 300,
                        overflowY: 'auto',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        marginBottom: 10,
                        padding: '4px 0',
                      }}>
                        {assistMessages.length === 0 && !assistLoading && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>
                              Quick actions:
                            </div>
                            {[
                              { label: 'Improve my prompt', msg: 'Review my current prompt and suggest improvements' },
                              { label: 'Suggest background', msg: 'Suggest an environment/background for my current prompt' },
                              { label: 'Add details', msg: 'What specific details should I add to make this prompt better?' },
                              { label: 'Make it more artistic', msg: 'How can I make this prompt more artistic and aesthetic?' },
                            ].map(action => (
                              <button
                                key={action.label}
                                onClick={() => sendAssistMessage(action.msg)}
                                style={{
                                  ...chipStyle,
                                  fontSize: 11,
                                  textAlign: 'left' as const,
                                  padding: '6px 10px',
                                  borderColor: 'rgba(16,185,129,0.2)',
                                }}
                              >
                                {action.label}
                              </button>
                            ))}
                          </div>
                        )}
                        {assistMessages.map((msg, i) => (
                          <div
                            key={i}
                            style={{
                              alignSelf: msg.role === 'user' ? 'flex-end' : 'flex-start',
                              maxWidth: '85%',
                              padding: '8px 12px',
                              borderRadius: 10,
                              fontSize: 12,
                              lineHeight: 1.6,
                              background: msg.role === 'user'
                                ? 'rgba(16,185,129,0.15)'
                                : 'rgba(255,255,255,0.05)',
                              border: `1px solid ${msg.role === 'user' ? 'rgba(16,185,129,0.25)' : 'var(--glass-border)'}`,
                              color: msg.role === 'user' ? 'var(--accent)' : 'var(--text-dim)',
                              whiteSpace: 'pre-wrap' as const,
                              wordBreak: 'break-word' as const,
                              fontFamily: 'var(--font)',
                            }}
                          >
                            {msg.text}
                            {msg.role === 'assistant' && msg.text.includes('```') && (
                              <button
                                onClick={() => applyCodeBlock(i)}
                                disabled={!!msg.applied}
                                style={{
                                  display: 'block',
                                  marginTop: 6,
                                  padding: '3px 10px',
                                  borderRadius: 5,
                                  border: `1px solid ${msg.applied ? 'rgba(16,185,129,0.15)' : 'rgba(16,185,129,0.3)'}`,
                                  background: msg.applied ? 'rgba(16,185,129,0.05)' : 'rgba(16,185,129,0.1)',
                                  color: msg.applied ? 'var(--text-muted)' : 'var(--accent)',
                                  fontSize: 10,
                                  fontWeight: 600,
                                  cursor: msg.applied ? 'default' : 'pointer',
                                  fontFamily: 'var(--mono)',
                                  opacity: msg.applied ? 0.6 : 1,
                                }}
                              >
                                {msg.applied ? 'Applied' : 'Apply to prompt'}
                              </button>
                            )}
                          </div>
                        ))}
                        {assistLoading && (
                          <div style={{
                            alignSelf: 'flex-start',
                            padding: '8px 12px',
                            borderRadius: 10,
                            background: 'rgba(255,255,255,0.05)',
                            border: '1px solid var(--glass-border)',
                            fontSize: 12,
                            color: 'var(--text-muted)',
                          }}>
                            Thinking...
                          </div>
                        )}
                        <div ref={assistEndRef} />
                      </div>
                      {/* Input */}
                      <div style={{ display: 'flex', gap: 6 }}>
                        <input
                          value={assistInput}
                          onChange={e => setAssistInput(e.target.value)}
                          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendAssistMessage(assistInput) } }}
                          placeholder="Ask about your prompt..."
                          style={{
                            ...inputStyle,
                            flex: 1,
                            fontSize: 12,
                          }}
                          disabled={assistLoading}
                        />
                        <button
                          onClick={() => sendAssistMessage(assistInput)}
                          disabled={assistLoading || !assistInput.trim()}
                          style={{
                            ...chipStyle,
                            padding: '8px 14px',
                            fontWeight: 700,
                            color: assistInput.trim() ? 'var(--accent)' : 'var(--text-muted)',
                            borderColor: assistInput.trim() ? 'rgba(16,185,129,0.3)' : 'var(--glass-border)',
                            opacity: assistLoading ? 0.5 : 1,
                          }}
                        >
                          Send
                        </button>
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Settings */}
            <Section title="Settings">
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                {/* Aspect Ratio */}
                <div style={{ flex: 1, minWidth: 140 }}>
                  <label style={labelStyle}>Aspect Ratio</label>
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                    {ASPECT_OPTIONS.map(opt => (
                      <button
                        key={opt.value}
                        onClick={() => setAspectRatio(opt.value)}
                        style={{
                          ...chipStyle,
                          ...(aspectRatio === opt.value ? chipActiveStyle : {}),
                        }}
                        title={opt.value}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Seed + Lock */}
                <div style={{ minWidth: 140 }}>
                  <label style={labelStyle}>Seed</label>
                  <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                    <input
                      type="number"
                      value={seed}
                      onChange={e => { setSeed(e.target.value); if (e.target.value) setSeedLocked(true) }}
                      placeholder="Random"
                      readOnly={seedLocked && !!seed}
                      style={{ ...inputStyle, flex: 1, opacity: seedLocked ? 0.8 : 1 }}
                    />
                    <button
                      onClick={() => { setSeedLocked(!seedLocked); if (seedLocked) { setSeed(''); setVaryMode(false) } }}
                      title={seedLocked ? 'Unlock seed' : 'Lock seed'}
                      style={{
                        ...chipStyle,
                        padding: '6px 8px',
                        fontSize: 13,
                        color: seedLocked ? 'var(--accent)' : 'var(--text-muted)',
                        borderColor: seedLocked ? 'rgba(16,185,129,0.4)' : 'var(--glass-border)',
                      }}
                    >
                      {seedLocked ? '🔒' : '🔓'}
                    </button>
                  </div>
                </div>

                {/* Safety Checker */}
                <div style={{ minWidth: 120 }}>
                  <label style={labelStyle}>Safety Filter</label>
                  <button
                    onClick={() => setSafetyChecker(!safetyChecker)}
                    style={{
                      ...chipStyle,
                      ...(safetyChecker ? { background: 'rgba(239,68,68,0.15)', borderColor: 'rgba(239,68,68,0.3)', color: '#ef4444' } : chipActiveStyle),
                    }}
                  >
                    {safetyChecker ? 'ON' : 'OFF'}
                  </button>
                </div>
              </div>
            </Section>

            {/* Vary mode banner */}
            {varyMode && (
              <div style={{
                padding: '8px 14px',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid rgba(16,185,129,0.25)',
                background: 'rgba(16,185,129,0.06)',
                fontSize: 12,
                color: 'var(--accent)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}>
                <span>🔒 Vary mode — seed locked to {seed}. Change a category and generate.</span>
                <button onClick={exitVary} style={{ ...chipStyle, fontSize: 10, padding: '3px 8px' }}>Exit Vary</button>
              </div>
            )}

            {/* Generate + Multi-Shot Buttons */}
            <div style={{ display: 'flex', gap: 10 }}>
              <button
                onClick={generate}
                disabled={status === 'generating' || status === 'polling'}
                style={{
                  ...generateBtnStyle,
                  flex: 1,
                  opacity: (status === 'generating' || status === 'polling') ? 0.6 : 1,
                }}
              >
                {status === 'generating' && 'Sending...'}
                {status === 'polling' && 'Generating...'}
                {(status === 'idle' || status === 'completed' || status === 'failed') && 'Generate'}
              </button>
              <button
                onClick={generateMultiShot}
                disabled={status === 'generating' || status === 'polling' || multiShotGenerating}
                style={{
                  ...generateBtnStyle,
                  flex: 'none',
                  padding: '14px 20px',
                  borderColor: 'rgba(59,130,246,0.3)',
                  background: 'rgba(59,130,246,0.12)',
                  color: '#3b82f6',
                  opacity: (status === 'generating' || status === 'polling' || multiShotGenerating) ? 0.5 : 1,
                }}
                title="Generate 6 camera angles from same reference"
              >
                Multi-Shot (6x)
              </button>
            </div>

            {/* Error */}
            <AnimatePresence>
              {error && (
                <motion.div
                  initial={{ opacity: 0, y: -8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  style={errorStyle}
                >
                  {error}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Right Column: Result */}
          <div style={{
            width: isMobile ? '100%' : 420,
            flexShrink: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}>
            <Section title="Result">
              {status === 'polling' && (
                <div style={resultPlaceholderStyle}>
                  <PulsingDot />
                  <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                    Generating image...
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'var(--mono)' }}>
                    Task: {taskId?.slice(0, 8)}...
                  </span>
                </div>
              )}

              {status === 'completed' && result && (
                <motion.div
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
                >
                  <div style={{
                    borderRadius: 'var(--radius)',
                    overflow: 'hidden',
                    border: '1px solid var(--glass-border)',
                  }}>
                    <img
                      src={result.savedUrl || result.url}
                      alt="Generated"
                      style={{ width: '100%', display: 'block' }}
                    />
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <a
                      href={result.savedUrl || result.url}
                      download
                      target="_blank"
                      rel="noopener noreferrer"
                      style={actionBtnStyle}
                    >
                      Download
                    </a>
                    {!result.savedUrl && (
                      <button
                        onClick={saveResult}
                        disabled={saving}
                        style={actionBtnStyle}
                      >
                        {saving ? 'Saving...' : 'Save to Library'}
                      </button>
                    )}
                    {result.savedUrl && (
                      <span style={{ fontSize: 11, color: 'var(--accent)', alignSelf: 'center', fontFamily: 'var(--mono)' }}>
                        Saved
                      </span>
                    )}
                    <button onClick={useAsReference} style={actionBtnStyle}>
                      Use as Ref
                    </button>
                    {lastGenContext && (
                      <button onClick={handleVary} style={{ ...actionBtnStyle, borderColor: 'rgba(16,185,129,0.3)', color: 'var(--accent)' }}>
                        Vary
                      </button>
                    )}
                  </div>
                  {/* Seed display */}
                  {result.seed != null && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
                      <span style={{ fontSize: 11, fontFamily: 'var(--mono)', color: 'var(--text-muted)' }}>
                        Seed: {result.seed}
                      </span>
                      <button
                        onClick={() => { setSeed(String(result.seed)); setSeedLocked(true) }}
                        style={{ ...chipStyle, padding: '2px 8px', fontSize: 10 }}
                      >
                        Lock
                      </button>
                    </div>
                  )}
                </motion.div>
              )}

              {(status === 'idle' || status === 'failed') && !result && (
                <div style={resultPlaceholderStyle}>
                  <span style={{ fontSize: 32, opacity: 0.3 }}>🎨</span>
                  <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                    Result will appear here
                  </span>
                </div>
              )}
            </Section>
          </div>
        </div>

        {/* Multi-Shot Overlay */}
        <AnimatePresence>
          {multiShotOpen && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              style={{
                position: 'fixed',
                inset: 0,
                zIndex: 200,
                background: 'rgba(0,0,0,0.85)',
                backdropFilter: 'blur(8px)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: isMobile ? 12 : 32,
              }}
              onClick={e => { if (e.target === e.currentTarget && !multiShotGenerating) setMultiShotOpen(false) }}
            >
              <motion.div
                initial={{ scale: 0.95, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.95, opacity: 0 }}
                style={{
                  ...glassCardStyle,
                  padding: isMobile ? 16 : 24,
                  maxWidth: 900,
                  width: '100%',
                  maxHeight: '90vh',
                  overflowY: 'auto',
                }}
              >
                {/* Header */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
                  <div>
                    <h2 style={{ fontSize: 18, fontWeight: 700 }}>Multi-Shot</h2>
                    <p style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'var(--mono)', marginTop: 2 }}>
                      6 camera angles — same model{multiShotSeed != null && ` — seed: ${multiShotSeed}`}
                    </p>
                  </div>
                  <button onClick={() => setMultiShotOpen(false)} style={{ ...chipStyle, fontSize: 13, padding: '6px 12px' }}>
                    Close
                  </button>
                </div>

                {/* 2x3 Grid */}
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(3, 1fr)',
                  gap: 12,
                }}>
                  {multiShotResults.map((r, i) => (
                    <div key={i} style={{
                      borderRadius: 'var(--radius)',
                      border: '1px solid var(--glass-border)',
                      overflow: 'hidden',
                      background: 'rgba(0,0,0,0.3)',
                    }}>
                      {/* Image or placeholder */}
                      <div style={{ aspectRatio: '3/4', position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        {r.status === 'completed' && r.url ? (
                          <img src={r.savedUrl || r.url} alt={r.label} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                        ) : r.status === 'failed' ? (
                          <span style={{ fontSize: 12, color: 'var(--danger)' }}>Failed</span>
                        ) : (
                          <PulsingDot />
                        )}
                      </div>
                      {/* Label + Save */}
                      <div style={{ padding: '8px 10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-dim)' }}>{r.label}</span>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Save All */}
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </>
  )
}

// ═══════════════════════════════════════════════════════════════════════════════
// SUB-COMPONENTS
// ═══════════════════════════════════════════════════════════════════════════════

function KeySetup({
  keyInput, setKeyInput, onSave, saving, error, mobile,
}: {
  keyInput: string
  setKeyInput: (v: string) => void
  onSave: () => void
  saving: boolean
  error: string
  mobile: boolean
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      style={{
        ...glassCardStyle,
        padding: mobile ? 24 : 40,
        maxWidth: 480,
        width: '100%',
        textAlign: 'center',
      }}
    >
      <div style={{ fontSize: 40, marginBottom: 16 }}>🔑</div>
      <h2 style={{ fontSize: 20, fontWeight: 700, marginBottom: 8 }}>
        Freepik API Key
      </h2>
      <p style={{ fontSize: 13, color: 'var(--text-dim)', marginBottom: 16, lineHeight: 1.6 }}>
        Enter your Freepik API key to start generating images.
        Starts with FPSX. Key is stored in your browser.
      </p>
      <a
        href="https://www.freepik.com/developers/dashboard/api-key"
        target="_blank"
        rel="noopener noreferrer"
        style={{
          display: 'block',
          padding: '14px 18px',
          marginBottom: 20,
          borderRadius: 10,
          border: '1px solid rgba(16,185,129,0.35)',
          background: 'rgba(16,185,129,0.1)',
          color: 'var(--accent)',
          fontSize: 14,
          fontWeight: 700,
          lineHeight: 1.5,
          textDecoration: 'none',
          textAlign: 'center' as const,
        }}
      >
        Get your API key at Freepik
        <span style={{ display: 'block', fontSize: 11, fontWeight: 400, color: 'var(--text-dim)', marginTop: 4 }}>
          Free $5 credit on signup
        </span>
      </a>
      <input
        type="password"
        value={keyInput}
        onChange={e => setKeyInput(e.target.value)}
        onKeyDown={e => e.key === 'Enter' && onSave()}
        placeholder="FPSX..."
        style={{
          ...inputStyle,
          width: '100%',
          marginBottom: 12,
          textAlign: 'center',
          fontSize: 14,
        }}
      />
      {error && (
        <div style={{ fontSize: 12, color: 'var(--danger)', marginBottom: 12 }}>
          {error}
        </div>
      )}
      <button
        onClick={onSave}
        disabled={saving || !keyInput.trim()}
        style={{
          ...generateBtnStyle,
          width: '100%',
          opacity: saving || !keyInput.trim() ? 0.5 : 1,
        }}
      >
        {saving ? 'Saving...' : 'Save & Continue'}
      </button>
    </motion.div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={glassCardStyle}>
      <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-dim)', marginBottom: 10, fontFamily: 'var(--mono)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
        {title}
      </div>
      {children}
    </div>
  )
}

function HighlightedPrompt({ text, selections }: {
  text: string
  selections: Record<Category, Set<string>>
}) {
  // Build a map: prompt text → color
  const colorMap: { text: string; color: string }[] = []
  for (const { key, items } of BUILDER_CATS) {
    for (const id of selections[key]) {
      const item = items.find(i => i.id === id)
      if (item) colorMap.push({ text: item.prompt, color: CAT_COLORS[key] })
    }
  }
  // Also highlight style footer
  for (const footer of Object.values(STYLE_FOOTERS)) {
    if (text.includes(footer)) {
      colorMap.push({ text: footer, color: '#6b7280' })
    }
  }

  if (colorMap.length === 0) return <>{text}</>

  // Split text into colored segments
  let remaining = text
  const parts: { text: string; color?: string }[] = []

  while (remaining.length > 0) {
    let earliestIdx = remaining.length
    let earliestMatch: typeof colorMap[0] | null = null
    for (const cm of colorMap) {
      const idx = remaining.indexOf(cm.text)
      if (idx !== -1 && idx < earliestIdx) {
        earliestIdx = idx
        earliestMatch = cm
      }
    }
    if (!earliestMatch) {
      parts.push({ text: remaining })
      break
    }
    if (earliestIdx > 0) {
      parts.push({ text: remaining.slice(0, earliestIdx) })
    }
    parts.push({ text: earliestMatch.text, color: earliestMatch.color })
    remaining = remaining.slice(earliestIdx + earliestMatch.text.length)
  }

  return (
    <>
      {parts.map((p, i) => (
        <span key={i} style={p.color ? {
          color: p.color,
          textDecoration: 'underline',
          textDecorationColor: p.color + '44',
          textUnderlineOffset: '3px',
        } : { color: 'var(--text-dim)' }}>
          {p.text}
        </span>
      ))}
    </>
  )
}

function PulsingDot() {
  return (
    <motion.div
      animate={{ scale: [1, 1.3, 1], opacity: [0.5, 1, 0.5] }}
      transition={{ repeat: Infinity, duration: 1.5 }}
      style={{
        width: 12,
        height: 12,
        borderRadius: '50%',
        background: 'var(--accent)',
      }}
    />
  )
}

// ═══════════════════════════════════════════════════════════════════════════════
// STYLES
// ═══════════════════════════════════════════════════════════════════════════════

const centerStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 24,
}

const glassCardStyle: CSSProperties = {
  background: 'var(--glass)',
  backdropFilter: 'blur(12px)',
  border: '1px solid var(--glass-border)',
  borderRadius: 'var(--radius)',
  padding: 16,
}

const inputStyle: CSSProperties = {
  padding: '8px 12px',
  borderRadius: 'var(--radius-sm)',
  border: '1px solid var(--glass-border)',
  background: 'rgba(0,0,0,0.3)',
  color: 'var(--text)',
  fontSize: 13,
  fontFamily: 'var(--font)',
  outline: 'none',
  transition: 'border-color 0.15s',
  width: '100%',
}

const textareaStyle: CSSProperties = {
  ...inputStyle,
  resize: 'vertical',
  fontFamily: 'var(--mono)',
  fontSize: 12,
  lineHeight: 1.6,
  minHeight: 100,
}

const labelStyle: CSSProperties = {
  display: 'block',
  fontSize: 11,
  fontWeight: 600,
  color: 'var(--text-muted)',
  marginBottom: 6,
  fontFamily: 'var(--mono)',
}

const chipStyle: CSSProperties = {
  padding: '5px 10px',
  borderRadius: 6,
  border: '1px solid var(--glass-border)',
  background: 'transparent',
  color: 'var(--text-dim)',
  fontSize: 11,
  fontFamily: 'var(--mono)',
  cursor: 'pointer',
  transition: 'all 0.15s',
  fontWeight: 500,
}

const chipActiveStyle: CSSProperties = {
  borderColor: 'rgba(16,185,129,0.4)',
  background: 'rgba(16,185,129,0.12)',
  color: 'var(--accent)',
}


const generateBtnStyle: CSSProperties = {
  padding: '14px 28px',
  borderRadius: 'var(--radius)',
  border: '1px solid rgba(16,185,129,0.3)',
  background: 'rgba(16,185,129,0.15)',
  color: 'var(--accent)',
  fontSize: 15,
  fontWeight: 700,
  cursor: 'pointer',
  fontFamily: 'var(--font)',
  transition: 'all 0.2s',
  textAlign: 'center',
}

const actionBtnStyle: CSSProperties = {
  padding: '8px 16px',
  borderRadius: 'var(--radius-sm)',
  border: '1px solid var(--glass-border)',
  background: 'var(--glass)',
  color: 'var(--text)',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  fontFamily: 'var(--font)',
  textDecoration: 'none',
  transition: 'all 0.15s',
}

const linkBtnStyle: CSSProperties = {
  background: 'none',
  border: '1px solid var(--glass-border)',
  borderRadius: 'var(--radius-sm)',
  padding: '4px 10px',
  cursor: 'pointer',
  color: 'var(--text-muted)',
  transition: 'all 0.15s',
}

const errorStyle: CSSProperties = {
  padding: '10px 14px',
  borderRadius: 'var(--radius-sm)',
  border: '1px solid rgba(239,68,68,0.3)',
  background: 'rgba(239,68,68,0.08)',
  color: '#ef4444',
  fontSize: 12,
  fontFamily: 'var(--mono)',
}

const resultPlaceholderStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 12,
  padding: 40,
  minHeight: 200,
}
