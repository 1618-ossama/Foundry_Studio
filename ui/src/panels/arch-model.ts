// The diagram of the contracts, which the compiler draws on request.
import { call } from '../backend'
import { get } from '../store'

export interface Member { name: string; visibility: string | null; mutability: string | null; type: string | null; src: string }
export type Kind = 'contract' | 'abstract' | 'interface' | 'library'
export type Relation = 'inherits' | 'creates' | 'uses' | 'references'
export interface ANode { id: string; name: string; source: string; src: string; kind: Kind; dependency: boolean; functions: Member[]; variables: Member[]; events: Member[]; errors: Member[]; modifiers: Member[] }
export interface AEdge { from: string; to: string; kind: Relation }
export interface Diagram { nodes: ANode[]; edges: AEdge[] }

let drawn: { of: unknown; tests: boolean; diagram: Promise<Diagram> } | undefined
/** Kept until the contracts change: in a large project it takes the compiler a second or two, and longer with the tests. */
export function diagram(tests: boolean): Promise<Diagram> {
  const of = get().contracts
  if (drawn?.of === of && (drawn.tests || !tests)) return drawn.diagram
  const mine = { of, tests, diagram: call<Diagram>('contracts.graph', { tests }) }
  mine.diagram.catch(() => drawn === mine && (drawn = undefined))
  return (drawn = mine).diagram
}
