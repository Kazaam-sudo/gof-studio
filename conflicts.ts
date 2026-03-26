import { Category } from './types'

export interface ConflictRule {
  description: string
  check: (selections: Record<Category, string[]>) => string | null
}

const INDOOR_POSE_IDS = [
  'shower-stand',
  'bathtub-recline',
  'doorframe-lean',
  'mirror-selfie',
  'desk-lean-forward',
  'window-sill',
  'toilet-sit-candid',
]

const OUTDOOR_LIGHTING_IDS = [
  'golden-hour',
  'harsh-sun',
  'overcast-soft',
]

const OUTDOOR_BEACH_POSE_IDS = [
  'beach-kneel',
]

const INDOOR_LIGHTING_IDS = [
  'bathroom-fluor',
  'tv-glow-dark',
  'laptop-screen',
  'string-lights',
]

const WATER_POSE_IDS = [
  'shower-stand',
  'bathtub-recline',
]

const NON_WATER_OUTFIT_IDS = [
  'latex-vinyl-set',
  'fishnet-bodysuit',
  'schoolgirl-skirt',
]

const LYING_POSE_IDS = [
  'flat-stretch-back',
  'side-s-curve',
  'prone-on-elbows',
  'knees-up-together',
  'frog-position',
  'side-hug-pillow',
  'spread-eagle',
  'stomach-ass-up',
  'legs-up-wall',
  'twisted-torso',
  'morning-stretch',
  'reading-in-bed',
]

const CLOTHING_OUTFIT_IDS = [
  'topless-only',
  'bottomless-only',
  'striped-lingerie-set',
  'black-lace-bodysuit',
  'red-lingerie-classic',
  'white-cotton-panties',
  'oversized-boyfriend-shirt',
  'crop-top-no-bra',
  'fishnet-bodysuit',
  'schoolgirl-skirt',
  'sheer-robe-open',
  'sports-bra-thong',
  'bikini-micro',
  'latex-vinyl-set',
  'babydoll-nightie',
  'thigh-highs-only',
  'harness-strappy',
  'hoodie-unzipped',
  'apron-naked',
  'wet-t-shirt',
  'cosplay-maid',
  'towel-wrapped',
  'chain-jewelry-only',
  'bedsheet-wrapped',
  'hands-bra',
  'hair-covering',
  'back-turned-nude',
  'silhouette-shadow',
  'bubble-bath',
  'sun-hat-bikini-bottom',
  'flowers-covering',
  'side-lying-leg-cover',
  'sarong-barely',
]

function hasAny(selected: string[], ids: string[]): boolean {
  return selected.some((s) => ids.includes(s))
}

export const conflictRules: ConflictRule[] = [
  {
    description: 'Indoor poses conflict with outdoor lighting',
    check: (selections) => {
      if (
        hasAny(selections.pose, INDOOR_POSE_IDS) &&
        hasAny(selections.light, OUTDOOR_LIGHTING_IDS)
      ) {
        return 'Indoor poses (shower, bathtub, doorframe, mirror, desk, window, toilet) conflict with outdoor lighting (golden hour, harsh sun, overcast). The lighting will look unnatural for an indoor scene.'
      }
      return null
    },
  },
  {
    description: 'Outdoor/beach poses conflict with indoor lighting',
    check: (selections) => {
      if (
        hasAny(selections.pose, OUTDOOR_BEACH_POSE_IDS) &&
        hasAny(selections.light, INDOOR_LIGHTING_IDS)
      ) {
        return 'Outdoor/beach poses conflict with indoor lighting (bathroom fluorescent, TV glow, laptop screen, string lights). The lighting will look unnatural for an outdoor scene.'
      }
      return null
    },
  },
  {
    description: 'Fully Nude conflicts with clothing outfits',
    check: (selections) => {
      if (
        selections.outfit.includes('fully-nude') &&
        hasAny(selections.outfit, CLOTHING_OUTFIT_IDS)
      ) {
        return '"Fully Nude" conflicts with other outfits that add clothing. The model cannot be both fully nude and wearing something. Pick one or the other.'
      }
      return null
    },
  },
  {
    description: 'Water poses conflict with non-water-compatible outfits',
    check: (selections) => {
      if (
        hasAny(selections.pose, WATER_POSE_IDS) &&
        hasAny(selections.outfit, NON_WATER_OUTFIT_IDS)
      ) {
        return 'Water-related poses (shower, bathtub) conflict with non-water-compatible outfits (latex, fishnet bodysuit, schoolgirl). These outfits do not make sense in a water setting.'
      }
      return null
    },
  },
  {
    description: 'Lying poses conflict with Worm\'s Eye camera',
    check: (selections) => {
      if (
        hasAny(selections.pose, LYING_POSE_IDS) &&
        selections.cam.includes('worms-eye')
      ) {
        return 'Lying poses conflict with "Worm\'s Eye" camera angle. A floor-level upward shot makes no sense when the subject is also on the floor.'
      }
      return null
    },
  },
  {
    description: 'Only one video prompt should be used at a time',
    check: (selections) => {
      if (selections.vid.length > 1) {
        return `Multiple video prompts selected (${selections.vid.length}). Video prompts should only be used one at a time for best results. Pick a single video action.`
      }
      return null
    },
  },
]

/**
 * Run all conflict rules against the current selections.
 * Returns an array of warning messages (empty if no conflicts).
 */
export function checkConflicts(
  selections: Record<Category, string[]>
): string[] {
  const warnings: string[] = []
  for (const rule of conflictRules) {
    const msg = rule.check(selections)
    if (msg) {
      warnings.push(msg)
    }
  }
  return warnings
}
