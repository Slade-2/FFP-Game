import { computed, reactive, ref } from 'vue';

export interface ExperiencePreferences {
  animations: boolean;
  sfx: boolean;
  bgm: boolean;
}

export const PREFERENCES_STORAGE_KEY = 'ffp:experience';

export const DEFAULT_PREFERENCES: Readonly<ExperiencePreferences> = {
  animations: true,
  sfx: true,
  bgm: false,
};

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadPreferences(storage: StorageLike | null = getDefaultStorage()): ExperiencePreferences {
  if (!storage) return { ...DEFAULT_PREFERENCES };
  try {
    const raw = storage.getItem(PREFERENCES_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFERENCES };
    const parsed = JSON.parse(raw) as Partial<Record<keyof ExperiencePreferences, unknown>>;
    return {
      animations: typeof parsed.animations === 'boolean' ? parsed.animations : DEFAULT_PREFERENCES.animations,
      sfx: typeof parsed.sfx === 'boolean' ? parsed.sfx : DEFAULT_PREFERENCES.sfx,
      bgm: typeof parsed.bgm === 'boolean' ? parsed.bgm : DEFAULT_PREFERENCES.bgm,
    };
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export function savePreferences(
  prefs: ExperiencePreferences,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify({
      animations: Boolean(prefs.animations),
      sfx: Boolean(prefs.sfx),
      bgm: Boolean(prefs.bgm),
    }));
  } catch {
    // Private browsing or storage quota exceeded — keep in-memory state working.
  }
}

export function isAnimationsEffective(prefs: Pick<ExperiencePreferences, 'animations'>, reducedMotion: boolean): boolean {
  return prefs.animations && !reducedMotion;
}

const prefs = reactive<ExperiencePreferences>(loadPreferences());
const reducedMotion = ref(false);
const animationsActive = computed(() => isAnimationsEffective(prefs, reducedMotion.value));

let initialized = false;
let mediaQuery: MediaQueryList | null = null;

function applyRootMotionClass() {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('no-animations', !animationsActive.value);
}

function handleReducedMotionChange(event: MediaQueryListEvent) {
  reducedMotion.value = event.matches;
  applyRootMotionClass();
}

export function initPreferences() {
  if (initialized) return;
  initialized = true;
  Object.assign(prefs, loadPreferences());
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    reducedMotion.value = mediaQuery.matches;
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleReducedMotionChange);
    } else if (typeof mediaQuery.addListener === 'function') {
      mediaQuery.addListener(handleReducedMotionChange);
    }
  }
  applyRootMotionClass();
}

export function setPreference<K extends keyof ExperiencePreferences>(key: K, value: ExperiencePreferences[K]) {
  prefs[key] = value;
  savePreferences(prefs);
  if (key === 'animations') applyRootMotionClass();
}

export function usePreferences() {
  initPreferences();
  return {
    prefs,
    reducedMotion,
    animationsActive,
    setPreference,
  };
}
