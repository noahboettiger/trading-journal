/**
 * Turning a broker's CSV export into trades.
 *
 * Brokers export one of two shapes and never agree on column names, so this
 * does three things: read the file, guess which column is which, and, when the
 * rows are individual fills rather than finished trades, pair them back into
 * round turns. All of it is pure, runs in the browser, and never sends the
 * file anywhere.
 */

import { num } from './calc.js'

const round2 = (v) => (v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 100) / 100)

// ---------------------------------------------------------------------------
// Reading the file
// ---------------------------------------------------------------------------

/**
 * Parse CSV text into rows of strings.
 *
 * Hand-rolled rather than pulled from a package because the whole grammar that
 * matters here is quotes, doubled quotes inside them, and newlines inside
 * them. Accepts CRLF, and skips a UTF-8 byte order mark, which Excel adds.
 */
export function parseCsv(text) {
  const src = String(text ?? '').replace(/^﻿/, '')
  const rows = []
  let row = []
  let cell = ''
  let quoted = false

  for (let i = 0; i < src.length; i++) {
    const ch = src[i]

    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          quoted = false
        }
      } else {
        cell += ch
      }
      continue
    }

    if (ch === '"') {
      quoted = true
    } else if (ch === ',') {
      row.push(cell)
      cell = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else {
      cell += ch
    }
  }
  if (cell !== '' || row.length) {
    row.push(cell)
    rows.push(row)
  }

  // A trailing newline leaves one empty row, and exports often carry blank
  // separator lines between sections.
  return rows
    .map((r) => r.map((c) => c.trim()))
    .filter((r) => r.some((c) => c !== ''))
}

/**
 * Split a parsed file into its header row and its data rows.
 *
 * Some exports put a title or an account summary above the real header, so the
 * header is taken to be the first row that looks like column names: several
 * cells, all non-empty, none of them obviously a number.
 */
export function splitHeader(rows) {
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const r = rows[i]
    if (r.length < 3) continue
    const named = r.filter((c) => c !== '' && num(c) === null).length
    if (named >= Math.max(3, Math.ceil(r.length * 0.6))) {
      return { header: r, rows: rows.slice(i + 1).filter((x) => x.length === r.length), headerIndex: i }
    }
  }
  return { header: rows[0] ?? [], rows: rows.slice(1), headerIndex: 0 }
}

// ---------------------------------------------------------------------------
// Guessing which column is which
// ---------------------------------------------------------------------------

/**
 * The journal fields an import can fill, with the header names brokers use.
 *
 * Matching is on a squashed, lowercased form of the header, so "Trade Date",
 * "trade_date" and "TRADE DATE" are the same thing. Longer aliases are tried
 * first so "exit price" never loses to "price".
 */
export const IMPORT_FIELDS = [
  { field: 'trade_date', label: 'Entry date', required: true,
    aliases: ['tradedate', 'entrydate', 'dateopened', 'openeddate', 'opendate', 'executiontime', 'datetime', 'date', 'time'] },
  { field: 'symbol', label: 'Ticker', required: true,
    aliases: ['underlyingsymbol', 'rootsymbol', 'symbol', 'ticker', 'instrument', 'contract', 'product'] },
  { field: 'side', label: 'Buy or sell', required: false,
    aliases: ['buysell', 'bs', 'side', 'action', 'direction', 'transactiontype', 'type'] },
  { field: 'contracts', label: 'Quantity', required: false,
    aliases: ['quantity', 'qty', 'contracts', 'filledqty', 'size', 'shares', 'lots'] },
  { field: 'entry_price', label: 'Entry price', required: false,
    aliases: ['entryprice', 'openprice', 'avgentryprice', 'buyprice', 'fillprice', 'price', 'avgprice', 'tradeprice'] },
  { field: 'exit_price', label: 'Exit price', required: false,
    aliases: ['exitprice', 'closeprice', 'avgexitprice', 'sellprice'] },
  { field: 'exit_date', label: 'Exit date', required: false,
    aliases: ['exitdate', 'dateclosed', 'closeddate', 'closedate'] },
  // Squashing drops the ampersand, so "Realized P&L" arrives as "realizedpl"
  // and both spellings have to be listed.
  { field: 'net_pnl', label: 'Net P&L', required: false,
    aliases: ['realizedpnl', 'realisedpnl', 'realizedpl', 'realisedpl', 'netpnl', 'netpl',
      'netprofit', 'profitloss', 'gainloss', 'pnl', 'pl', 'proceeds'] },
  { field: 'commissions', label: 'Commissions', required: false,
    aliases: ['commissions', 'commission', 'fees', 'totalfees', 'comm'] },
  { field: 'option_type', label: 'Call or put', required: false,
    aliases: ['callorput', 'putorcall', 'callput', 'putcall', 'optiontype', 'righttype', 'right', 'cp', 'type'] },
  { field: 'strike', label: 'Strike', required: false,
    aliases: ['strikeprice', 'strike'] },
  { field: 'expiration', label: 'Expiration', required: false,
    aliases: ['expirationdate', 'expirydate', 'expiration', 'expiry', 'exp'] },
  { field: 'notes', label: 'Notes', required: false,
    aliases: ['notes', 'description', 'memo', 'comment'] },
]

const squash = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')

/** Best-guess mapping of journal field to column index, for a header row. */
export function guessMapping(header) {
  const squashed = header.map(squash)
  const mapping = {}
  const taken = new Set()

  for (const { field, aliases } of IMPORT_FIELDS) {
    // Exact header match first, then a header that contains the alias, with
    // the longest alias winning so "exit price" beats a bare "price".
    let found = -1
    for (const alias of aliases) {
      const exact = squashed.findIndex((h, i) => !taken.has(i) && h === alias)
      if (exact !== -1) { found = exact; break }
    }
    if (found === -1) {
      for (const alias of aliases) {
        // Short aliases like "bs" and "cp" only ever match a whole header,
        // since as a substring they turn up inside unrelated column names.
        if (alias.length < 3) continue
        const partial = squashed.findIndex((h, i) => !taken.has(i) && h.includes(alias))
        if (partial !== -1) { found = partial; break }
      }
    }
    if (found !== -1) {
      mapping[field] = found
      taken.add(found)
    }
  }
  return mapping
}

// ---------------------------------------------------------------------------
// Reading values out of a row
// ---------------------------------------------------------------------------

/** A date in whatever shape the export used, as YYYY-MM-DD, or null. */
export function toIsoDate(raw) {
  let s = String(raw ?? '').trim()
  if (!s) return null

  // Schwab writes a settled-later row as "11/02/2026 as of 10/30/2026". The
  // second date is when the trade actually happened, which is the one a
  // journal wants.
  const asOf = s.match(/as of\s+(.+)$/i)
  if (asOf) s = asOf[1].trim()

  // Already ISO, possibly with a time after it.
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`

  // US style, which is what most retail brokers export.
  const us = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/)
  if (us) {
    const year = us[3].length === 2 ? `20${us[3]}` : us[3]
    return `${year}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`
  }

  // "15 Dec 2026", "Dec 15 2026", "15-DEC-26".
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
  const named = s.match(/(\d{1,2})[\s-]*([a-zA-Z]{3})[a-zA-Z]*[\s-]*(\d{2,4})/)
    ?? s.match(/([a-zA-Z]{3})[a-zA-Z]*[\s-]*(\d{1,2})[\s,-]*(\d{2,4})/)
  if (named) {
    const monthFirst = months.includes(named[1].toLowerCase().slice(0, 3))
    const month = months.indexOf((monthFirst ? named[1] : named[2]).toLowerCase().slice(0, 3))
    const day = monthFirst ? named[2] : named[1]
    if (month !== -1) {
      const year = named[3].length === 2 ? `20${named[3]}` : named[3]
      return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    }
  }
  return null
}

/** A money figure, tolerating $, thousands separators and (123.45) negatives. */
export function toMoney(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return null
  const negative = /^\(.*\)$/.test(s) || s.startsWith('-')
  const cleaned = s.replace(/[(),$\s]/g, '').replace(/^-/, '')
  const value = num(cleaned)
  if (value === null) return null
  return negative ? -value : value
}

/** Which way a fill went, from whatever the export calls it. */
export function toSide(raw) {
  const s = squash(raw)
  if (!s) return null
  if (/^(b|buy|bot|bought|buytoopen|bto|buytoclose|btc|long)/.test(s)) return 'buy'
  if (/^(s|sell|sld|sold|selltoopen|sto|selltoclose|stc|short)/.test(s)) return 'sell'
  return null
}

/** Call or put, from a header cell that may be a single letter. */
export function toOptionType(raw) {
  const s = squash(raw)
  if (!s) return null
  if (s.startsWith('c')) return 'call'
  if (s.startsWith('p')) return 'put'
  return null
}

/**
 * Pull a contract out of a symbol that carries the whole thing in one cell.
 *
 * Several brokers, Schwab among them, do not give strike and expiration their
 * own columns and write "QQQ 01/15/2027 655.00 P" instead. Returns null for a
 * plain ticker, which is how a share or futures row is told apart from an
 * options one.
 */
export function parseContractSymbol(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return null

  // Ticker, date, strike, C or P, in that order, however it is spaced.
  const spaced = s.match(/^([A-Za-z.\/]{1,8})\s+(\d{1,2}\/\d{1,2}\/\d{2,4})\s+([\d.]+)\s*([CP])\b/i)
  if (spaced) {
    return {
      symbol: spaced[1].toUpperCase(),
      expiration: toIsoDate(spaced[2]),
      strike: num(spaced[3]),
      option_type: spaced[4].toUpperCase() === 'C' ? 'call' : 'put',
    }
  }

  // OCC format: ticker, YYMMDD, C or P, then the strike in thousandths.
  const occ = s.replace(/\s+/g, '').match(/^([A-Za-z.]{1,6})(\d{6})([CP])(\d{8})$/i)
  if (occ) {
    const [, ticker, ymd, cp, strike] = occ
    return {
      symbol: ticker.toUpperCase(),
      expiration: `20${ymd.slice(0, 2)}-${ymd.slice(2, 4)}-${ymd.slice(4, 6)}`,
      strike: num(strike) / 1000,
      option_type: cp.toUpperCase() === 'C' ? 'call' : 'put',
    }
  }

  return null
}

/**
 * What an Action column is telling us: which way the fill went, whether it
 * opened or closed, and how it closed when the broker closed it for us.
 *
 * Assignment and expiration are closes with no price, which is the point: the
 * contract went to zero rather than being bought back, and recording a missing
 * price as a missing trade would lose the result entirely.
 */
export function readAction(raw) {
  const s = squash(raw)
  if (!s) return null
  if (s.startsWith('assign')) return { side: 'buy', effect: 'close', close_method: 'assigned', price: 0 }
  if (s.startsWith('expire')) return { side: 'buy', effect: 'close', close_method: 'expired_worthless', price: 0 }

  const side = toSide(raw)
  if (!side) return null
  const effect = /toclose|tc$|^stc|^btc/.test(s) ? 'close' : /toopen|^sto|^bto/.test(s) ? 'open' : null
  return { side, effect, close_method: null, price: null }
}

/** Rows that move cash rather than record a trade, which must not be imported. */
const NON_TRADE_ACTIONS = [
  'journal', 'moneylinktransfer', 'transfer', 'wire', 'deposit', 'withdrawal',
  'cashdividend', 'qualifieddividend', 'dividend', 'interest', 'margininterest',
  'fee', 'servicefee', 'taxwithholding', 'internaltransfer', 'reinvestdividend',
]
export const isNonTradeAction = (raw) => {
  const s = squash(raw)
  return !!s && NON_TRADE_ACTIONS.some((a) => s === a || s.startsWith(a))
}

// ---------------------------------------------------------------------------
// Rows to trades
// ---------------------------------------------------------------------------

const cell = (row, mapping, field) =>
  mapping[field] === undefined ? '' : (row[mapping[field]] ?? '')

/** One CSV row read through the mapping, before any pairing. */
function readRow(row, mapping) {
  const rawSymbol = String(cell(row, mapping, 'symbol') || '').trim()
  // A contract packed into the symbol cell wins over separate columns, since
  // a broker that writes it that way has no separate columns to read.
  const packed = parseContractSymbol(rawSymbol)

  const optionType = packed?.option_type ?? toOptionType(cell(row, mapping, 'option_type'))
  const strike = packed?.strike ?? toMoney(cell(row, mapping, 'strike'))
  const expiration = packed?.expiration ?? toIsoDate(cell(row, mapping, 'expiration'))
  const isOptions = optionType !== null || strike !== null || expiration !== null

  const rawAction = cell(row, mapping, 'side')
  const action = readAction(rawAction)
  const qty = toMoney(cell(row, mapping, 'contracts'))
  const price = action?.price ?? toMoney(cell(row, mapping, 'entry_price'))

  return {
    trade_date: toIsoDate(cell(row, mapping, 'trade_date')),
    exit_date: toIsoDate(cell(row, mapping, 'exit_date')),
    symbol: (packed?.symbol ?? rawSymbol).toUpperCase(),
    rawSymbol,
    action: String(rawAction || '').trim(),
    side: action?.side ?? toSide(rawAction),
    effect: action?.effect ?? null,
    close_method: action?.close_method ?? null,
    nonTrade: isNonTradeAction(rawAction) || !rawSymbol,
    // A negative quantity is how some exports mark a sale, so the sign is a
    // side rather than a size.
    contracts: qty === null ? null : Math.abs(qty),
    signedQty: qty,
    entry_price: price,
    exit_price: toMoney(cell(row, mapping, 'exit_price')),
    net_pnl: toMoney(cell(row, mapping, 'net_pnl')),
    commissions: toMoney(cell(row, mapping, 'commissions')),
    option_type: optionType,
    strike,
    expiration,
    notes: String(cell(row, mapping, 'notes') || '').trim() || null,
    asset_class: isOptions ? 'options' : 'futures',
  }
}

/**
 * Put the rows in the order the fills actually happened.
 *
 * Statements are usually newest first, and pairing fills depends entirely on
 * reading opens before closes: taken backwards, a buy-to-close arrives with
 * nothing open and the trade comes out with no exit at all. Several fills
 * often share a date, so the file's own order is the tiebreak, which means
 * the whole file has to be turned around rather than just sorted by date.
 */
export function orderOldestFirst(rows) {
  const dated = rows.filter((r) => r.trade_date)
  const first = dated[0]?.trade_date
  const last = dated[dated.length - 1]?.trade_date
  const descending = !!first && !!last && first > last

  const ordered = descending
    ? [...rows].reverse().map((r, i) => ({ ...r, index: i }))
    : rows
  return [...ordered].sort((a, b) =>
    String(a.trade_date ?? '').localeCompare(String(b.trade_date ?? '')) || a.index - b.index)
}

/** What makes two fills the same instrument: ticker, and the contract if any. */
const instrumentKey = (r) =>
  [r.symbol, r.option_type ?? '', r.strike ?? '', r.long_strike ?? '', r.short_strike ?? '', r.expiration ?? ''].join('|')

/**
 * Fold pairs of legs filled together back into the spread they really were.
 *
 * A vertical goes to the broker as one combo order but comes back as two
 * rows, and left alone it imports as two unrelated single options whose
 * figures mean nothing on their own. Two fills on the same day, same ticker,
 * same expiration, same type, same size, opposite sides and different strikes
 * is that combo order, so they are rewritten as one fill at the net price.
 *
 * Which leg is the long one depends on what the fill was doing: opening, the
 * bought leg is long; closing, the sold leg is the one being let go. The net
 * is always the long leg's price less the short leg's, so it reads as a debit
 * when paid and a credit when received either way round.
 */
export function detectSpreads(rows) {
  const groups = new Map()
  for (const r of rows) {
    if (r.asset_class !== 'options' || !r.effect || r.strike === null) continue
    const key = [r.trade_date, r.symbol, r.option_type, r.expiration, r.effect, r.contracts].join('|')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(r)
  }

  const folded = new Set()
  const spreads = []
  for (const group of groups.values()) {
    if (group.length !== 2) continue
    const [a, b] = group
    if (a.side === b.side || a.strike === b.strike) continue
    if (a.side === null || b.side === null) continue

    const bought = a.side === 'buy' ? a : b
    const sold = a.side === 'buy' ? b : a
    // Opening, the leg bought is the one held long; closing, the leg sold is.
    const longLeg = a.effect === 'open' ? bought : sold
    const shortLeg = longLeg === bought ? sold : bought
    if (longLeg.entry_price === null || shortLeg.entry_price === null) continue

    const net = round2(longLeg.entry_price - shortLeg.entry_price)
    // Paying on the way in means the spread is held long; receiving on the way
    // out means a long spread is the one being let go.
    const side = a.effect === 'open' ? (net > 0 ? 'buy' : 'sell') : (net > 0 ? 'sell' : 'buy')
    spreads.push({
      ...longLeg,
      strategy: 'vertical',
      strike: null,
      long_strike: longLeg.strike,
      short_strike: shortLeg.strike,
      side,
      entry_price: Math.abs(net),
      commissions: (longLeg.commissions ?? 0) + (shortLeg.commissions ?? 0),
      legRows: [longLeg, shortLeg],
    })
    folded.add(a).add(b)
  }

  return [...rows.filter((r) => !folded.has(r)), ...spreads]
    .sort((x, y) => String(x.trade_date ?? '').localeCompare(String(y.trade_date ?? '')))
}

/**
 * Pair a list of fills back into round turns.
 *
 * Walks each instrument's fills in order, carrying a signed position. A trade
 * opens when the position leaves flat and closes when it returns to flat, and
 * the prices are quantity-weighted, so scaling in and out is handled without
 * any special case. Anything still open when the file ends is returned as an
 * open trade rather than dropped.
 */
export function pairFills(fills) {
  const byInstrument = new Map()
  for (const f of fills) {
    const k = instrumentKey(f)
    if (!byInstrument.has(k)) byInstrument.set(k, [])
    byInstrument.get(k).push(f)
  }

  const trades = []
  const orphans = []
  for (const group of byInstrument.values()) {
    // Date first, then opens before closes, then the file's own order. The
    // middle rule matters because a statement written newest first puts a
    // same-day close above its open, and read that way the trade comes out
    // with no exit. You cannot close on a day before you opened on it.
    const rank = (r) => (r.effect === 'open' ? 0 : r.effect === 'close' ? 1 : 0)
    const ordered = [...group].sort((a, b) =>
      String(a.trade_date ?? '').localeCompare(String(b.trade_date ?? ''))
      || rank(a) - rank(b)
      || (a.index ?? 0) - (b.index ?? 0))

    let position = 0
    let open = null

    for (const f of ordered) {
      // A close with nothing open belongs to a position opened before the file
      // starts. Folding it into the next trade would corrupt that trade, so it
      // comes out on its own, flagged, for the trader to decide about.
      if (position === 0 && f.effect === 'close') {
        orphans.push({ ...f, orphanClose: true })
        continue
      }
      // Prefer an explicit side; fall back to the sign on the quantity.
      const signed = f.side === 'sell' ? -(f.contracts ?? 0)
        : f.side === 'buy' ? (f.contracts ?? 0)
        : (f.signedQty ?? 0)
      if (!signed) continue
      const price = f.entry_price ?? f.exit_price
      const fees = Math.abs(f.commissions ?? 0)

      if (position === 0) {
        open = {
          ...f,
          direction: signed > 0 ? 'long' : 'short',
          openQty: 0, openNotional: 0, closeQty: 0, closeNotional: 0,
          closes: [],
          commissions: 0,
          close_method: null,
          trade_date: f.trade_date,
          exit_date: null,
        }
      }
      if (!open) continue
      open.commissions += fees

      // Trust the broker when it says which way a fill went, and fall back on
      // the position only when it does not.
      const opening = f.effect ? f.effect === 'open'
        : position === 0 || Math.sign(signed) === Math.sign(position)
      if (opening) {
        open.openQty += Math.abs(signed)
        open.openNotional += Math.abs(signed) * (price ?? 0)
      } else {
        const closing = Math.min(Math.abs(signed), Math.abs(position))
        open.closeQty += closing
        open.closeNotional += closing * (price ?? 0)
        open.closes.push({ exited_on: f.trade_date, contracts: closing, price: price ?? 0 })
        open.exit_date = f.trade_date
        if (f.close_method) open.close_method = f.close_method
      }
      position += signed

      if (position === 0) {
        trades.push(finishPair(open))
        open = null
      }
    }

    if (open && open.openQty > 0) trades.push(finishPair(open, { stillOpen: true }))
  }

  for (const o of orphans) {
    trades.push({
      ...finishPair({
        ...o,
        direction: o.side === 'sell' ? 'long' : 'short',
        openQty: o.contracts ?? 0,
        openNotional: (o.contracts ?? 0) * (o.entry_price ?? 0),
        closeQty: 0, closeNotional: 0, closes: [], commissions: o.commissions ?? 0,
      }, { stillOpen: true }),
      orphanClose: true,
    })
  }

  return trades.sort((a, b) => String(a.trade_date ?? '').localeCompare(String(b.trade_date ?? '')))
}

function finishPair(open, { stillOpen = false } = {}) {
  // Four places, not two: an average of several fills lands between cents,
  // and rounding it to the penny throws away real dollars once it is
  // multiplied back out by the contract size.
  const avg = (notional, qty) => (qty > 0 ? Math.round((notional / qty) * 10000) / 10000 : null)
  const entry = avg(open.openNotional, open.openQty)
  const exit = stillOpen ? null : avg(open.closeNotional, open.closeQty)
  // Several closing fills are the position being scaled out of, which the
  // journal records fill by fill rather than flattening to an average.
  const scaledOut = !stillOpen && open.closes.length > 1

  const base = {
    trade_date: open.trade_date,
    exit_date: stillOpen ? null : open.exit_date,
    symbol: open.symbol,
    asset_class: open.asset_class,
    direction: open.direction,
    status: stillOpen ? 'open' : 'closed',
    contracts: open.openQty,
    option_type: open.option_type,
    strike: open.strike,
    strategy: open.strategy ?? null,
    long_strike: open.long_strike ?? null,
    short_strike: open.short_strike ?? null,
    expiration: open.expiration,
    commissions: round2(open.commissions) || 0,
    close_method: stillOpen ? null : open.close_method,
    notes: open.notes,
    exits: scaledOut ? open.closes.map((c, i) => ({ ...c, sort_order: i })) : [],
  }
  if (open.asset_class === 'options') {
    return {
      ...base,
      option_side: open.direction === 'long' ? 'buy' : 'sell',
      entry_premium: entry,
      exit_premium: scaledOut ? null : exit,
    }
  }
  return { ...base, entry_price: entry, exit_price: scaledOut ? null : exit }
}

/**
 * Join trades that were really one position being rolled.
 *
 * A roll reaches the broker as two orders and the statement as two contracts,
 * so paired naively it becomes two trades: the old strike closed at a loss and
 * the new one opened fresh. The money is right but the story is gone, and the
 * story is the point. Why was it rolled, what did rolling it end up costing or
 * saving, would closing have been better.
 *
 * The signature is narrow on purpose: one contract closed in full on the same
 * day another of the same ticker and type opened, in the same direction, for
 * the same size. Anything looser would start merging positions that merely
 * happened to overlap.
 */
export function mergeRolls(trades) {
  const chain = [...trades]
  const absorbed = new Set()

  const rolledInto = (a) => chain.find((b) =>
    b !== a && !absorbed.has(b)
    && b.asset_class === 'options' && a.asset_class === 'options'
    // A spread's roll moves two strikes at once, which a roll row cannot say.
    && !a.strategy && !b.strategy
    && b.symbol === a.symbol && b.option_type === a.option_type
    && b.option_side === a.option_side
    && a.status === 'closed' && a.exit_date && b.trade_date === a.exit_date
    // The new leg has to open strictly after the old one did. Without this,
    // two contracts opened the same day and closed on different days look
    // like a roll, when really they were held side by side the whole time.
    && b.trade_date > a.trade_date
    && b.contracts === a.contracts
    // A different contract, otherwise it is the same position reopened.
    && (b.strike !== a.strike || b.expiration !== a.expiration))

  for (const a of chain) {
    if (absorbed.has(a)) continue
    let current = a
    let next = rolledInto(current)
    while (next) {
      absorbed.add(next)
      a.rolls = [
        ...(a.rolls ?? []),
        {
          rolled_on: next.trade_date,
          // What it cost to let the old contract go, and what the new one
          // brought in. Two fills, which is how the broker reported it.
          close_cost: current.exit_premium,
          new_credit: next.entry_premium,
          new_strike: next.strike,
          new_expiration: next.expiration,
          new_contracts: next.contracts,
          sort_order: (a.rolls ?? []).length,
        },
      ]
      a.commissions = round2((a.commissions ?? 0) + (next.commissions ?? 0))
      a.status = next.status
      a.exit_date = next.exit_date
      a.exit_premium = next.exit_premium
      a.exits = next.exits ?? []
      a.close_method = next.close_method
      current = next
      next = rolledInto(current)
    }
    if (a.rolls?.length) a.import_key = undefined
  }

  return chain.filter((t) => !absorbed.has(t))
}

/** One finished trade per row, for exports that already pair them up. */
function asCompletedTrades(rows) {
  return rows.map((r) => {
    const direction = r.side === 'sell' ? 'short' : 'long'
    const closed = r.exit_price !== null || r.exit_date !== null || r.net_pnl !== null
    const base = {
      trade_date: r.trade_date,
      exit_date: r.exit_date,
      symbol: r.symbol,
      asset_class: r.asset_class,
      direction,
      status: closed ? 'closed' : 'open',
      contracts: r.contracts,
      option_type: r.option_type,
      strike: r.strike,
      expiration: r.expiration,
      commissions: r.commissions ?? 0,
      notes: r.notes,
      net_pnl: r.net_pnl,
    }
    if (r.asset_class === 'options') {
      return { ...base, option_side: r.side ?? 'buy', entry_premium: r.entry_price, exit_premium: r.exit_price }
    }
    return { ...base, entry_price: r.entry_price, exit_price: r.exit_price }
  })
}

/**
 * A stable fingerprint for a source row, so re-importing a file that overlaps
 * one already loaded adds nothing rather than a second copy. Deliberately
 * built from what the broker reported, not from anything edited afterwards.
 */
/**
 * Dollar value of a one-point move, per futures contract, so an imported
 * futures trade computes its own P&L instead of arriving at zero.
 */
export const POINT_VALUES = {
  ES: 50, MES: 5, NQ: 20, MNQ: 2, YM: 5, MYM: 0.5, RTY: 50, M2K: 5,
  GC: 100, MGC: 10, SI: 5000, SIL: 1000, CL: 1000, MCL: 100, NG: 10000, QG: 2500,
  ZB: 1000, ZN: 1000, ZF: 1000, ZT: 2000, '6E': 125000, '6J': 12500000, '6B': 62500,
  HG: 25000, PL: 50, ZC: 50, ZS: 50, ZW: 50, BTC: 5, MBT: 0.1, ETH: 50, MET: 0.1,
}

/**
 * The root of a futures symbol, without its contract month.
 *
 * Platforms write the expiry into the symbol, so the same instrument arrives
 * as MNQZ5 one quarter and MNQH6 the next. Keeping them apart would split one
 * instrument's record across every contract ever traded, which is not how
 * anyone thinks about it, so the month code comes off.
 */
export function futuresRoot(symbol) {
  const s = String(symbol ?? '').trim().toUpperCase()
  // Root, then a month letter, then a one or two digit year.
  const m = s.match(/^([A-Z0-9]{1,4}?)([FGHJKMNQUVXZ])(\d{1,2})$/)
  if (m && POINT_VALUES[m[1]]) return m[1]
  return s
}

export const pointValueFor = (symbol) => POINT_VALUES[futuresRoot(symbol)] ?? null

/**
 * Which book a trade belongs in, by what it actually is.
 *
 * A short put secured by cash is a different game from buying premium, judged
 * on return to collateral rather than on R, and the journals are separate for
 * that reason. A spread is short premium too but it is secured by its long
 * leg, so it belongs with the swings.
 */
export function routeKind(t) {
  if (t.asset_class !== 'options') return 'futures_day'
  if (!t.strategy && t.option_side === 'sell' && t.option_type === 'put') return 'options_csp'
  return 'options_swing'
}

/** The style that goes with each book, so a routed trade is not left unlabelled. */
export const STYLE_FOR_KIND = {
  futures_day: 'Day Trade',
  options_swing: 'Swing Trade',
  options_csp: 'Cash-Secured Put',
}

export function importKey(t) {
  return [
    t.trade_date ?? '', t.symbol ?? '', t.asset_class ?? '',
    t.option_type ?? '', t.strike ?? '', t.long_strike ?? '', t.short_strike ?? '', t.expiration ?? '',
    t.contracts ?? '', t.entry_price ?? t.entry_premium ?? '',
    t.exit_date ?? '', t.exit_price ?? t.exit_premium ?? '',
    (t.exits ?? []).map((e) => `${e.exited_on}:${e.contracts}@${e.price}`).join(';'),
  ].join('|')
}

/**
 * The whole pipeline: CSV text plus a mapping, out the other side as trades
 * ready to save, each with the problems that would stop it being saved.
 */
export function buildTrades(text, {
  mapping, rowMode = 'trades', journalId = null, defaults = {}, combineSpreads = true,
  linkRolls = true, journals = null,
} = {}) {
  const all = parseCsv(text)
  const { header, rows } = splitHeader(all)
  const map = mapping ?? guessMapping(header)

  const read = orderOldestFirst(rows.map((r, i) => ({ ...readRow(r, map), index: i })))
  // Cash movements share the file with trades and have to go before anything
  // tries to pair them into positions.
  const skipped = read.filter((r) => r.nonTrade)
  const tradeRows = read.filter((r) => !r.nonTrade)

  const prepared = rowMode === 'fills' && combineSpreads ? detectSpreads(tradeRows) : tradeRows
  const paired = rowMode === 'fills' ? pairFills(prepared) : asCompletedTrades(prepared)
  const built = rowMode === 'fills' && linkRolls ? mergeRolls(paired) : paired

  // A book per kind of trade when the caller offers the list, otherwise
  // everything goes wherever it was told.
  const bookFor = (t) => {
    if (!journals) return journalId
    const kind = routeKind(t)
    return journals.find((j) => j.kind === kind)?.id ?? journalId
  }

  // Telling shares from futures: a recognised futures root settles it, and
  // failing that, a bare ticker in a file full of options contracts is stock,
  // while the same ticker in a file with no options at all is a future nobody
  // has a point value for.
  const hasOptions = built.some((t) => t.asset_class === 'options')

  return {
    header,
    mapping: map,
    sourceRows: rows.length,
    skippedRows: skipped.map((r) => ({ action: r.action, symbol: r.rawSymbol })),
    spreadsFound: prepared.filter((r) => r.strategy === 'vertical').length,
    rollsFound: built.reduce((n, t) => n + (t.rolls?.length ?? 0), 0),
    trades: built.map((t) => {
      const known = pointValueFor(t.symbol) !== null
      const shares = t.asset_class !== 'options' && !t.option_type && !known && hasOptions
      const isFutures = t.asset_class === 'futures' && !shares
      const trade = {
        ...defaults,
        ...t,
        // A futures symbol carries its contract month, which would split one
        // instrument's record across every expiry ever traded.
        symbol: isFutures ? futuresRoot(t.symbol) : t.symbol,
        point_value: isFutures ? (t.point_value ?? pointValueFor(t.symbol)) : t.point_value,
        journal_id: bookFor(t),
        // A statement never says whether something was a swing or a day
        // trade, so the style comes from what the trade is, same as the book.
        trade_style: t.trade_style ?? defaults.trade_style ?? STYLE_FOR_KIND[routeKind(t)] ?? null,
        import_key: t.import_key ?? importKey(t),
      }
      const problems = []
      if (t.orphanClose) problems.push('closes a position opened before this file')
      if (!trade.symbol) problems.push('no ticker')
      if (!trade.trade_date) problems.push('no entry date')
      if (!trade.contracts) problems.push('no quantity')
      // An options journal has nowhere to put shares, so these are shown but
      // left out unless the trader says otherwise.
      return { ...trade, problems, shares, route: routeKind(t) }
    }),
  }
}
