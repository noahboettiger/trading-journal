/** Types for import.js, which the import page leans on heavily. */

export interface ImportField {
  field: string
  label: string
  required: boolean
  aliases: string[]
}

export interface BuiltTrade {
  [key: string]: any
  symbol: string
  trade_date: string | null
  exit_date: string | null
  asset_class: string
  status: string
  contracts: number | null
  strategy: string | null
  long_strike: number | null
  short_strike: number | null
  option_type: string | null
  strike: number | null
  expiration: string | null
  exits: { exited_on: string | null; contracts: number; price: number; sort_order: number }[]
  close_method: string | null
  import_key: string
  problems: string[]
  shares: boolean
}

export interface BuildResult {
  header: string[]
  mapping: Record<string, number>
  sourceRows: number
  skippedRows: { action: string; symbol: string }[]
  spreadsFound: number
  trades: BuiltTrade[]
}

export const IMPORT_FIELDS: ImportField[]

export function parseCsv(text: string): string[][]
export function splitHeader(rows: string[][]): { header: string[]; rows: string[][]; headerIndex: number }
export function guessMapping(header: string[]): Record<string, number>
export function toIsoDate(raw: unknown): string | null
export function toMoney(raw: unknown): number | null
export function toSide(raw: unknown): string | null
export function toOptionType(raw: unknown): string | null
export function parseContractSymbol(raw: unknown): {
  symbol: string; expiration: string | null; strike: number | null; option_type: string
} | null
export function readAction(raw: unknown): {
  side: string; effect: string | null; close_method: string | null; price: number | null
} | null
export function isNonTradeAction(raw: unknown): boolean
export function orderOldestFirst<T>(rows: T[]): T[]
export function detectSpreads<T>(rows: T[]): T[]
export function pairFills(fills: unknown[]): BuiltTrade[]
export function importKey(trade: unknown): string

export function buildTrades(
  text: string,
  options?: {
    mapping?: Record<string, number>
    rowMode?: string
    journalId?: number | null
    defaults?: Record<string, unknown>
    combineSpreads?: boolean
  },
): BuildResult
