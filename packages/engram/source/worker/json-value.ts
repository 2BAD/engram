const describe = (value: unknown): string | undefined => {
  if (value === undefined) {
    return 'undefined'
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    return String(value)
  }
  if (typeof value === 'bigint' || typeof value === 'function' || typeof value === 'symbol') {
    return typeof value
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) {
      return (value as object).constructor.name
    }
  }
  return undefined
}

export const findNonJson = (value: unknown, path = '$', seen = new Set<object>()): string | undefined => {
  const problem = describe(value)
  if (problem !== undefined) {
    return `${path} is ${problem}`
  }
  if (value === null || typeof value !== 'object') {
    return undefined
  }
  if (seen.has(value)) {
    return `${path} is circular`
  }
  seen.add(value)
  const entries = Array.isArray(value)
    ? value.map((item, index) => [`[${index}]`, item] as const)
    : Object.entries(value).map(([key, item]) => [`.${key}`, item] as const)
  for (const [suffix, item] of entries) {
    const found = findNonJson(item, `${path}${suffix}`, seen)
    if (found !== undefined) {
      return found
    }
  }
  seen.delete(value)
  return undefined
}
