// Workout records contain plain JSON values. WebView 91 and 95 lack structuredClone.
export function cloneWorkoutData<T>(data: T): T {
  return typeof structuredClone === 'function' ? structuredClone(data) : JSON.parse(JSON.stringify(data))
}

export function parseWeight(value: string | number) {
  if (typeof value === 'string' && !value.trim()) return null
  const kg = typeof value === 'string' ? Number(value.trim().replace(',', '.')) : value
  const rounded = Math.round(kg * 100) / 100
  return kg >= 0 && Number.isSafeInteger(Math.round(kg * 100)) ? rounded : null
}

export function scrollBehavior(): ScrollBehavior {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
}
