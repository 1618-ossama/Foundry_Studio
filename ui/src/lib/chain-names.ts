/** Well-known public chains. A name says nothing about the node: a fork has the same id. */
const NAMES: Record<number, string> = {
  1: 'Ethereum', 10: 'OP Mainnet', 56: 'BNB Smart Chain', 100: 'Gnosis', 137: 'Polygon', 250: 'Fantom', 324: 'ZKsync Era',
  8453: 'Base', 17000: 'Holesky', 42161: 'Arbitrum One', 42220: 'Celo', 43114: 'Avalanche', 59144: 'Linea', 80002: 'Polygon Amoy',
  84532: 'Base Sepolia', 421614: 'Arbitrum Sepolia', 534352: 'Scroll', 560048: 'Hoodi', 11155111: 'Sepolia', 11155420: 'OP Sepolia',
}
export const chainName = (id: number | null | undefined) => (id == null ? 'Unknown chain' : NAMES[id] ?? `Chain ${id}`)
