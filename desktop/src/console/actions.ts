import type { ConsoleAction } from '../bridge'

/** The request a caller would send, its required parameters left as placeholders. */
export function template(action: ConsoleAction): string {
  const params = Object.fromEntries(
    action.params.filter(param => param.required).map(param => [param.name, `<${param.name}>`]),
  )
  return JSON.stringify({ action: action.name, params }, null, 2)
}

/** The search box finds an action by its name and by the names of its parameters. */
export function matches(action: ConsoleAction, query: string): boolean {
  const words = query.trim().toLowerCase()
  return (
    !words ||
    action.name.toLowerCase().includes(words) ||
    action.params.some(param => param.name.toLowerCase().includes(words))
  )
}
